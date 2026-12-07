'use client';

import { useParams } from 'next/navigation';
import { RealtimeSettingsCard } from '@/components/realtime-settings-card';
import { RealtimeInspectorPanel } from '@/components/realtime-inspector-panel';
import { RealtimeLimitsCard } from '@/components/realtime-limits-card';

export default function RealtimePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <RealtimeSettingsCard projectId={id} />
      <RealtimeInspectorPanel projectId={id} />
      <RealtimeLimitsCard projectId={id} />
    </div>
  );
}
