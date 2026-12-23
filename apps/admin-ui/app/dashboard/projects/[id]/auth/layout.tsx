import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectAuthLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['projectAuth']}>{children}</SegmentMessages>;
}
