import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectSqlLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['sqlWorkbench']}>{children}</SegmentMessages>;
}
