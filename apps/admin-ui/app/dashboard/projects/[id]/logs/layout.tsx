import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

// `projectsPlan` is read by the plan summary in the create-project dialog, which this page opens to import again.
export default function ProjectLogsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['projectsPlan', 'projectLogs']}>{children}</SegmentMessages>;
}
