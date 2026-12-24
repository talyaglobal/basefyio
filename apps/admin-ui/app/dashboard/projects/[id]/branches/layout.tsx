import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectBranchesLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['branches']}>{children}</SegmentMessages>;
}
