import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function IntegrationsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['migrationRepo', 'integrations']}>{children}</SegmentMessages>;
}
