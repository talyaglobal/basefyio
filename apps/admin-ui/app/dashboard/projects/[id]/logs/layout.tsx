import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

// Read by the plan summary in the create-project dialog, which this page opens to import again.
export default function ProjectLogsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['projectsPlan']}>{children}</SegmentMessages>;
}
