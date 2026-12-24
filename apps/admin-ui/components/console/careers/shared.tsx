'use client';

import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { JobApplicationStatus, JobPostingStatus } from '@/lib/careers-types';
import {
  APPLICATION_STATUSES,
  EMPLOYMENT_TYPES,
  POSTING_STATUSES,
  WORK_MODES,
  applicationStatusTone,
  joinList,
  postingStatusTone,
  retentionDaysUntilDue,
} from '@/lib/careers-utils';
import type { JobEmploymentType, JobWorkMode } from '@/lib/careers-types';

const HINT_FIELDS = ['about', 'location', 'workMode', 'title', 'summary', 'team', 'responsibilities', 'requirements'] as const;

/** The words for the values of the careers API. A value the dashboard does not know is shown as it is. */
export function useCareersText() {
  const t = useTranslations('consoleCareers');
  const locale = useLocale();
  return {
    applicationStatus: (s: JobApplicationStatus): string =>
      APPLICATION_STATUSES.includes(s) ? t(`applicationStatus.${s}`) : s,
    postingStatus: (s: JobPostingStatus): string => (POSTING_STATUSES.includes(s) ? t(`postingStatus.${s}`) : s),
    employmentType: (v: JobEmploymentType): string => (EMPLOYMENT_TYPES.includes(v) ? t(`employmentType.${v}`) : v),
    workMode: (v: JobWorkMode | null): string => (v ? (WORK_MODES.includes(v) ? t(`workMode.${v}`) : v) : ''),
    /** "Due now", "In 1 day", "In 45 days". */
    retention: (retainUntil: string): string => {
      const days = retentionDaysUntilDue(retainUntil);
      return days === null ? t('retention.due') : t('retention.inDays', { days });
    },
    /** Hint line for a draft: "Add a location before publishing." */
    publishHint: (missing: string[] | undefined): string => {
      if (!missing || missing.length === 0) return '';
      const names = missing.map((field) => {
        const known = HINT_FIELDS.find((name) => name === field);
        return known ? t(`publishHint.${known}`) : t('publishHint.other', { field });
      });
      return t('publishHint.sentence', { list: joinList(names, locale) });
    },
  };
}

export function ApplicationStatusBadge({ status }: { status: JobApplicationStatus }) {
  const text = useCareersText();
  return (
    <Badge variant={applicationStatusTone(status)} dot>
      {text.applicationStatus(status)}
    </Badge>
  );
}

export function PostingStatusBadge({ status }: { status: JobPostingStatus }) {
  const text = useCareersText();
  return (
    <Badge variant={postingStatusTone(status)} dot>
      {text.postingStatus(status)}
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
