import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function MarketingAgencyLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['consoleMarketing']}>{children}</SegmentMessages>;
}
