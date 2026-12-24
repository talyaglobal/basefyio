import type { ReactNode } from 'react';
import { DashboardShell } from '@/components/dashboard-shell';
import { SegmentMessages } from '@/components/segment-messages';

// `assistant` is here because the AI panel is part of the shell; it leaves once the panel loads on demand.
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <SegmentMessages namespaces={['shell', 'assistant']}>
      <DashboardShell>{children}</DashboardShell>
    </SegmentMessages>
  );
}
