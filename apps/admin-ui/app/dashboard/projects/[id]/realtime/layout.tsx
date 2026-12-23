import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function RealtimeLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['realtime']}>{children}</SegmentMessages>;
}
