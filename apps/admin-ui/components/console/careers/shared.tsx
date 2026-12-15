'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import type { JobApplicationStatus, JobPostingStatus } from '@/lib/careers-types';
import {
  applicationStatusLabel,
  applicationStatusTone,
  postingStatusLabel,
  postingStatusTone,
} from '@/lib/careers-utils';

export function ApplicationStatusBadge({ status }: { status: JobApplicationStatus }) {
  return (
    <Badge variant={applicationStatusTone(status)} dot>
      {applicationStatusLabel(status)}
    </Badge>
  );
}

export function PostingStatusBadge({ status }: { status: JobPostingStatus }) {
  return (
    <Badge variant={postingStatusTone(status)} dot>
      {postingStatusLabel(status)}
    </Badge>
  );
}

/** A labelled value in the application dialog; renders nothing when empty. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
