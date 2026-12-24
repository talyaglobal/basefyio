'use client';

import { useState } from 'react';
import { Briefcase, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { JobPostingListItem } from '@/lib/careers-types';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner, ErrorState, th, thRight, td, tdRight } from '@/components/console/ui';
import { formatDateTime } from '@/components/console/format';
import { useTimeAgo } from '@/components/console/console-time';
import { PostingStatusBadge, useCareersText } from './shared';
import { PostingEditor } from './posting-editor';

export function PostingsTab({
  postings,
  loading,
  error,
  onRetry,
  onChanged,
}: {
  postings: JobPostingListItem[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onChanged: () => void;
}) {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleCareers.postings');
  const text = useCareersText();
  // `null` closed, 'new' a blank editor, otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {t('intro')}
        </p>
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus aria-hidden />
          {t('new')}
        </Button>
      </div>

      {loading && !postings ? (
        <Spinner />
      ) : error && !postings ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : !postings || postings.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title={t('noneTitle')}
          description={t('noneDescription')}
        >
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus aria-hidden />
            {t('new')}
          </Button>
        </EmptyState>
      ) : (
        <DataTable caption={t('tableCaption')}>
          <thead className="border-b bg-muted/50">
            <tr>
              <th className={th}>{t('columns.posting')}</th>
              <th className={th}>{t('columns.team')}</th>
              <th className={th}>{t('columns.status')}</th>
              <th className={thRight}>{t('columns.applications')}</th>
              <th className={thRight}>{t('columns.new')}</th>
              <th className={th}>{t('columns.updated')}</th>
              <th className={th}>
                <span className="sr-only">{t('columns.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {postings.map((p) => {
              const hint = p.status === 'DRAFT' ? text.publishHint(p.missingForPublish) : '';
              const meta = [text.employmentType(p.employmentType), text.workMode(p.workMode), p.location]
                .filter(Boolean)
                .join(' · ');
              return (
                <tr key={p.id} className="hover:bg-hover">
                  <td className={`${td} min-w-56`}>
                    <div className="font-medium">{p.title}</div>
                    <div className="text-xs text-muted-foreground">{meta || `/${p.slug}`}</div>
                    {hint && <div className="mt-0.5 text-xs text-warning-text">{hint}</div>}
                  </td>
                  <td className={td}>{p.team}</td>
                  <td className={td}>
                    <PostingStatusBadge status={p.status} />
                  </td>
                  <td className={tdRight}>{p.applicationCount}</td>
                  <td className={tdRight}>{p.newCount > 0 ? <span className="font-medium text-brand-text">{p.newCount}</span> : 0}</td>
                  <td className={`${td} whitespace-nowrap text-muted-foreground`} title={formatDateTime(p.updatedAt)}>
                    {timeAgo(p.updatedAt)}
                  </td>
                  <td className={`${td} text-right`}>
                    <Button variant="outline" size="sm" onClick={() => setEditing(p.id)} aria-label={t('editLabel', { title: p.title })}>
                      <Pencil aria-hidden />
                      {t('edit')}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      )}

      <PostingEditor
        target={editing}
        onClose={() => setEditing(null)}
        onChanged={onChanged}
      />
    </div>
  );
}
