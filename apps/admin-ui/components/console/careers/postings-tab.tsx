'use client';

import { useState } from 'react';
import { Briefcase, Pencil, Plus } from 'lucide-react';
import type { JobPostingListItem } from '@/lib/careers-types';
import { employmentTypeLabel, publishHint, workModeLabel } from '@/lib/careers-utils';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner, ErrorState, th, thRight, td, tdRight } from '@/components/console/ui';
import { timeAgo, formatDateTime } from '@/components/console/format';
import { PostingStatusBadge } from './shared';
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
  // `null` closed, 'new' a blank editor, otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Drafts are never public. A posting goes live on the careers page when you publish it.
        </p>
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus aria-hidden />
          New posting
        </Button>
      </div>

      {loading && !postings ? (
        <Spinner />
      ) : error && !postings ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : !postings || postings.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title="No postings yet"
          description="Create a posting, fill in the role text, then publish it. Applications are only accepted for published postings."
        >
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus aria-hidden />
            New posting
          </Button>
        </EmptyState>
      ) : (
        <DataTable caption="Job postings">
          <thead className="border-b bg-muted/50">
            <tr>
              <th className={th}>Posting</th>
              <th className={th}>Team</th>
              <th className={th}>Status</th>
              <th className={thRight}>Applications</th>
              <th className={thRight}>New</th>
              <th className={th}>Updated</th>
              <th className={th}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {postings.map((p) => {
              const hint = p.status === 'DRAFT' ? publishHint(p.missingForPublish) : '';
              const meta = [employmentTypeLabel(p.employmentType), workModeLabel(p.workMode), p.location]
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
                    <Button variant="outline" size="sm" onClick={() => setEditing(p.id)} aria-label={`Edit ${p.title}`}>
                      <Pencil aria-hidden />
                      Edit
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
