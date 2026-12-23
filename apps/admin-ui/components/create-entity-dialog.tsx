'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

// ── Create Entity Dialog ────────────────────────────────────

export function CreateEntityDialog({
  open,
  onOpenChange,
  projectId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  onCreated: (logicalName: string) => void;
}) {
  const t = useTranslations('tableCreate');
  const tErrors = useTranslations('errors');
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { toast.error(t('entity.nameRequired')); return; }
    if (!displayName.trim()) { toast.error(t('entity.displayNameRequired')); return; }
    setSaving(true);
    try {
      const created = await api.projects.createEntityDefinition(projectId, {
        logicalName: name.trim(),
        displayName: displayName.trim(),
        fields: [],
        description: description.trim() || undefined,
      });
      toast.success(t('entity.created', { name: displayName }));
      const logicalName = created?.logicalName ?? name.trim();
      setName(''); setDisplayName(''); setDescription('');
      onOpenChange(false);
      onCreated(logicalName);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('entity.title')}</DialogTitle>
          <DialogDescription>{t('entity.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label>{t('entity.name')}</Label>
            <Input placeholder={t('entity.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <div>
            <Label>{t('entity.displayName')}</Label>
            <Input placeholder={t('entity.displayNamePlaceholder')} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            {name.trim() && !displayName.trim() && (
              <p className="mt-1 text-xs text-muted-foreground">{t('entity.displayNameHint')}</p>
            )}
          </div>
          <div>
            <Label>{t('entity.about')}</Label>
            <Input placeholder={t('entity.aboutPlaceholder')} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            {/* Both names are required: the button waits for them instead of answering with a toast (#354). */}
            <Button type="submit" disabled={saving || !name.trim() || !displayName.trim()}>
              {saving ? t('creating') : t('entity.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
