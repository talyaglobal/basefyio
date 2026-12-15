'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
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
import { errorMessage } from '@/components/console/careers/shared';

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com').replace(/\/+$/, '');

export default function CareersPage() {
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
      setSummaryError(errorMessage(err, 'Could not load the careers summary'));
    }
  }, []);

  const loadPostings = useCallback(async () => {
    setPostingsLoading(true);
    try {
      setPostings(await api.careers.postings());
      setPostingsError(null);
    } catch (err) {
      setPostingsError(errorMessage(err, 'Could not load the postings'));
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
        title: 'Accept applications',
        description:
          'The public careers form starts taking applications, and the CVs and personal details people send are stored until you delete them.',
        confirmText: 'Turn on',
      });
      if (!ok) return;
    }
    setToggling(true);
    try {
      await api.careers.setAccepting(next);
      toast.success(next ? 'Now accepting applications' : 'Applications are switched off');
      await loadSummary();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not change the setting'));
    } finally {
      setToggling(false);
    }
  }

  const accepting = !!summary?.accepting;

  return (
    <div>
      <PageHeader
        title="Careers"
        description="Postings and applications. With the switch off, the public form refuses applications."
        actions={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="flex items-center gap-2">
              <Switch
                id="careers-accepting"
                aria-label="Accepting applications"
                checked={accepting}
                disabled={!summary || toggling}
                onCheckedChange={(v) => void toggleAccepting(v)}
              />
              <label htmlFor="careers-accepting" className="text-sm font-medium">
                Accepting applications
              </label>
            </div>
            <Button variant="outline" size="sm" asChild>
              <a href={`${SITE_URL}/careers`} target="_blank" rel="noopener noreferrer">
                View public page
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
              Applications
              {summary.newApplications > 0 && (
                <span className="ml-1.5 tabular-nums text-brand-text">{summary.newApplications} new</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="postings">
              Postings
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
