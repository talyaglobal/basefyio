import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function UsageLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['organizations', 'usage', 'usageMeter', 'functionsUsage']}>{children}</SegmentMessages>;
}
