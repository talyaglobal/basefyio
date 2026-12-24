import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function SeoLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['consoleSeo']}>{children}</SegmentMessages>;
}
