'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/ui/page-header';
import { RealtimeSettingsCard } from '@/components/realtime-settings-card';
import { RealtimeInspectorPanel } from '@/components/realtime-inspector-panel';
import { RealtimeSourceCard } from '@/components/realtime-source-card';
import { RealtimeLimitsCard } from '@/components/realtime-limits-card';
import { RealtimeChannelAccessCard } from '@/components/realtime-channel-access-card';

export default function RealtimePage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('realtime');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} />
      <RealtimeSettingsCard projectId={id} />
      <RealtimeChannelAccessCard projectId={id} />
      <RealtimeSourceCard projectId={id} />
      <RealtimeInspectorPanel projectId={id} />
      <RealtimeLimitsCard projectId={id} />
    </div>
  );
}
