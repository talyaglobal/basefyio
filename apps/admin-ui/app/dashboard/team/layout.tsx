import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function TeamLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['organizations', 'team']}>{children}</SegmentMessages>;
}
