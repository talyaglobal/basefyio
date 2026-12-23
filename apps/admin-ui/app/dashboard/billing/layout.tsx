import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function BillingLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['organizations', 'billing', 'usageMeter', 'functionsUsage', 'costs']}>{children}</SegmentMessages>;
}
