'use client';

import { useTranslations } from 'next-intl';
import type { ProjectActivityItem } from '@/lib/types';
import type { Translator } from '@/lib/i18n/translator';
import { useActivityText } from '@/lib/i18n/use-activity-text';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';

/** The words of the type filter for the kinds it names, else a word of projectLogs.timeline.category, or a name. */
const CATEGORIES = {
  supabase_import: 'timeline.category.supabaseImport',
  project: 'timeline.category.project',
  compute: 'timeline.category.project',
  sql: 'timeline.category.sql',
  data_query: 'timeline.category.dataQuery',
  auth: 'timeline.category.auth',
  table: 'timeline.category.database',
  collection: 'kind.collection',
  storage: 'timeline.category.storage',
  data_import: 'timeline.category.dataImport',
  project_export: 'timeline.category.export',
  project_backup: 'timeline.category.backup',
  project_backup_restore: 'timeline.category.backup',
  custom_domain: 'timeline.category.customDomain',
  flow: 'kind.flow',
  functions: 'kind.functions',
  embeddings: 'kind.embeddings',
  agent: 'timeline.category.agent',
} as const;
const NAMES: Record<string, string> = { github: 'GitHub', vercel: 'Vercel', buildfyio: 'Buildfyio' };

/** The label of a kind such as `table.created`; the first part of a kind this version does not know. */
function categoryLabel(kind: string, t: Translator<'projectLogs'>): string {
  if (kind === 'project.secrets_revealed') return t('timeline.category.credentials');
  const [group, event = ''] = kind.split('.');
  if (Object.hasOwn(CATEGORIES, group)) return t(CATEGORIES[group as keyof typeof CATEGORIES]);
  if (group.endsWith('_migration')) return t('timeline.category.migration');
  if (group === 'rag') return 'RAG';
  if (group === 'integration') return NAMES[event.split('_')[0]] ?? group;
  return group;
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
  const t = useTranslations('projectLogs');
  const say = useActivityText();
  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {emptyText ?? t('timeline.empty')}
      </p>
    );
  }

  return (
    <ul className={cn('space-y-0', className)}>
      {items.map((item) => ({ ...item, ...say(item) })).map((item) => (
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
                {categoryLabel(item.kind, t)}
              </span>
              <time
                className="text-xs text-muted-foreground"
                dateTime={item.createdAt}
              >
                {formatDateTime(item.createdAt)}
              </time>
              <span className="text-xs text-muted-foreground">
                {t('timeline.by', { name: item.userId ? item.actorName || item.userId : t('timeline.system') })}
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
