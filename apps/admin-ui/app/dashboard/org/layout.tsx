import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function OrgLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['organizations', 'org']}>{children}</SegmentMessages>;
}
