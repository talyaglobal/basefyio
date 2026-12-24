import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function OrganizationBillingLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['billing', 'usageMeter', 'functionsUsage', 'costs']}>{children}</SegmentMessages>;
}
