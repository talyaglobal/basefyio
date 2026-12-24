'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { ExternalLink } from 'lucide-react';
import { api } from '@/lib/api';
import type { CareersSummary, JobPostingListItem } from '@/lib/careers-types';
import { PageHeader, Spinner, ErrorState } from '@/components/console/ui';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { ApplicationsTab } from '@/components/console/careers/applications-tab';
import { PostingsTab } from '@/components/console/careers/postings-tab';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com').replace(/\/+$/, '');

export default function CareersPage() {
  const t = useTranslations('consoleCareers.page');
  const tErrors = useTranslations('errors');
  const [summary, setSummary] = useState<CareersSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [postings, setPostings] = useState<JobPostingListItem[] | null>(null);
  const [postingsLoading, setPostingsLoading] = useState(true);
  const [postingsError, setPostingsError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [tab, setTab] = useState('applications');

  const loadSummary = useCallback(async () => {
    try {
      const s = await api.careers.summary();
      setSummary(s);
      setSummaryError(null);
      // The sidebar badge follows the same number.
      window.dispatchEvent(new CustomEvent('careers:new-count', { detail: s.newApplications }));
    } catch (err) {
      setSummaryError(errorText(err, tErrors, { fallback: t('summaryFailed') }));
    }
  }, []);

  const loadPostings = useCallback(async () => {
    setPostingsLoading(true);
    try {
      setPostings(await api.careers.postings());
      setPostingsError(null);
    } catch (err) {
      setPostingsError(errorText(err, tErrors, { fallback: t('postingsFailed') }));
    } finally {
      setPostingsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
    void loadPostings();
  }, [loadSummary, loadPostings]);

  async function toggleAccepting(next: boolean) {
    if (next) {
      const ok = await confirmDialog({
        title: t('turnOnDialog.title'),
        description: t('turnOnDialog.description'),
        confirmText: t('turnOnDialog.confirm'),
      });
      if (!ok) return;
    }
    setToggling(true);
    try {
      await api.careers.setAccepting(next);
      toast.success(next ? t('nowAccepting') : t('switchedOff'));
      await loadSummary();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('settingFailed') }));
    } finally {
      setToggling(false);
    }
  }

  const accepting = !!summary?.accepting;

  return (
    <div>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="flex items-center gap-2">
              <Switch
                id="careers-accepting"
                aria-label={t('accepting')}
                checked={accepting}
                disabled={!summary || toggling}
                onCheckedChange={(v) => void toggleAccepting(v)}
              />
              <label htmlFor="careers-accepting" className="text-sm font-medium">
                {t('accepting')}
              </label>
            </div>
            <Button variant="outline" size="sm" asChild>
              <a href={`${SITE_URL}/careers`} target="_blank" rel="noopener noreferrer">
                {t('viewPublic')}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          </div>
        }
      />

      {!summary ? (
        summaryError ? (
          <ErrorState message={summaryError} onRetry={() => void loadSummary()} />
        ) : (
          <Spinner />
        )
      ) : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-5">
            <TabsTrigger value="applications">
              {t('tabApplications')}
              {summary.newApplications > 0 && (
                <span className="ml-1.5 tabular-nums text-brand-text">{t('newCount', { count: summary.newApplications })}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="postings">
              {t('tabPostings')}
              <span className="ml-1.5 tabular-nums text-muted-foreground">{postings?.length ?? ''}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="applications">
            <ApplicationsTab postings={postings ?? []} summary={summary} onSummaryChanged={() => void loadSummary()} />
          </TabsContent>
          <TabsContent value="postings">
            <PostingsTab
              postings={postings}
              loading={postingsLoading}
              error={postingsError}
              onRetry={() => void loadPostings()}
              onChanged={() => {
                void loadPostings();
                void loadSummary();
              }}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
