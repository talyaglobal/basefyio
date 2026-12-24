import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectFlowsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['flows']}>{children}</SegmentMessages>;
}
