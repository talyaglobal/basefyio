'use client';

import { useTranslations } from 'next-intl';
import type { ProjectActivityItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';

/** A word of the catalog (projectLogs.timeline.category), or the name of a product. */
type Category = { key: 'supabaseImport' | 'project' | 'credentials' | 'sql' | 'auth' | 'database' | 'storage' | 'dataImport' | 'export' | 'backup' } | { name: string };

const KIND_LABELS: Record<string, Category> = {
  'supabase_import.completed': { key: 'supabaseImport' },
  'supabase_import.failed': { key: 'supabaseImport' },
  'supabase_import.cancelled': { key: 'supabaseImport' },
  'project.created': { key: 'project' },
  'project.updated': { key: 'project' },
  'project.deleted': { key: 'project' },
  'project.restored': { key: 'project' },
  'project.permanent_delete': { key: 'project' },
  'project.moved_team': { key: 'project' },
  'project.secrets_revealed': { key: 'credentials' },
  'sql.executed': { key: 'sql' },
  'sql.changed': { key: 'sql' },
  'sql.failed': { key: 'sql' },
  'integration.github_connected': { name: 'GitHub' },
  'integration.github_disconnected': { name: 'GitHub' },
  'integration.vercel_connected': { name: 'Vercel' },
  'integration.vercel_disconnected': { name: 'Vercel' },
  'integration.buildfyio_connected': { name: 'Buildfyio' },
  'integration.buildfyio_disconnected': { name: 'Buildfyio' },
  'integration.buildfyio_env_synced': { name: 'Buildfyio' },
  'auth.config_updated': { key: 'auth' },
  'table.created': { key: 'database' },
  'table.dropped': { key: 'database' },
  'table.row_inserted': { key: 'database' },
  'table.row_updated': { key: 'database' },
  'table.row_deleted': { key: 'database' },
  'table.rows_deduplicated': { key: 'database' },
  'table.column_added': { key: 'database' },
  'table.column_updated': { key: 'database' },
  'table.column_deleted': { key: 'database' },
  'table.foreign_key_added': { key: 'database' },
  'table.foreign_key_deleted': { key: 'database' },
  'storage.bucket_created': { key: 'storage' },
  'storage.bucket_updated': { key: 'storage' },
  'storage.bucket_deleted': { key: 'storage' },
  'storage.object_uploaded': { key: 'storage' },
  'storage.object_deleted': { key: 'storage' },
  'storage.s3_key_created': { key: 'storage' },
  'storage.s3_key_revoked': { key: 'storage' },
  'auth.user_created': { key: 'auth' },
  'auth.user_updated': { key: 'auth' },
  'auth.user_password_reset': { key: 'auth' },
  'auth.user_deleted': { key: 'auth' },
  'data_import.started': { key: 'dataImport' },
  'data_import.completed': { key: 'dataImport' },
  'data_import.failed': { key: 'dataImport' },
  'project_export.started': { key: 'export' },
  'project_backup_restore.started': { key: 'backup' },
  'project.rls_bootstrap': { key: 'project' },
};

function categoryForKind(kind: string): Category {
  return KIND_LABELS[kind] ?? { name: kind.split('.')[0] ?? kind };
}

export interface ProjectActivityTimelineProps {
  items: ProjectActivityItem[];
  className?: string;
  /** Shown instead of the default when there is nothing to list (e.g. a filter matched nothing). */
  emptyText?: string;
}

export function ProjectActivityTimeline({
  items,
  className,
  emptyText,
}: ProjectActivityTimelineProps) {
  const t = useTranslations('projectLogs.timeline');
  const label = (category: Category) => ('key' in category ? t(`category.${category.key}`) : category.name);
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {emptyText ?? t('empty')}
      </p>
    );
  }

  return (
    <ul className={cn('space-y-0', className)}>
      {items.map((item) => (
        <li
          key={item.id}
          className="relative flex gap-4 border-l border-border pb-6 pl-5 last:pb-0"
        >
          <span
            className="absolute -left-1.5 top-1.5 h-3 w-3 rounded-full border-2 border-background bg-primary"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-xs font-medium text-muted-foreground">
                {label(categoryForKind(item.kind))}
              </span>
              <time
                className="text-xs text-muted-foreground"
                dateTime={item.createdAt}
              >
                {formatDateTime(item.createdAt)}
              </time>
              <span className="text-xs text-muted-foreground">
                {t('by', { name: item.actorName || (item.userId ? item.userId : t('system')) })}
              </span>
            </div>
            <p className="text-sm font-medium text-foreground">{item.title}</p>
            {item.detail ? (
              <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                {item.detail}
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
