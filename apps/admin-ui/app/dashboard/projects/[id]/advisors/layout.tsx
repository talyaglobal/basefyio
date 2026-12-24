import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectAdvisorsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['advisors', 'advisorRules']}>{children}</SegmentMessages>;
}
