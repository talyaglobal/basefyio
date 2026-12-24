'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import { useActivityText } from '@/lib/i18n/use-activity-text';
import type { ProjectActivityItem } from '@/lib/types';
import { formatDateTime } from '@/lib/format';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * The activity log of a project in the trash (#190). The project pages do not
 * open for a trashed project, so its history is read here until the purge.
 */
export function TrashedProjectActivityDialog({
  project,
  onOpenChange,
}: {
  project: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('projects.activity');
  const tErrors = useTranslations('errors');
  const say = useActivityText(!!project);
  const [items, setItems] = useState<ProjectActivityItem[] | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    setItems(null);
    setFailure(null);
    api.projects
      .listActivity(project.id, { page: 1, limit: 200 })
      .then((res) => !cancelled && setItems(res.items))
      .catch((error: unknown) => !cancelled && setFailure({ error }));
    return () => {
      cancelled = true;
    };
  }, [project]);

  return (
    <Dialog open={!!project} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title', { name: project?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {failure ? (
          <p className="text-sm text-destructive">{errorText(failure.error, tErrors, { fallback: t('failed') })}</p>
        ) : items === null ? (
          <p className="text-sm text-muted-foreground">{t('loading')}</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="divide-y text-sm">
            {items.map((item) => ({ ...item, ...say(item) })).map((item) => (
              <li key={item.id} className="py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{item.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatDateTime(item.createdAt)}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {item.userId ? item.actorName || item.userId : t('system')}
                  {item.detail ? ` · ${item.detail}` : ''}
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
