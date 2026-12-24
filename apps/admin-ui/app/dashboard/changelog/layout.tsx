import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ChangelogLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['changelog']}>{children}</SegmentMessages>;
}
