import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

// The folder (home) is not part of the address: it keeps this layout off the other dashboard pages.
// `projectsPlan` is read by the plan summary in the create-project dialog.
export default function HomeLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['home', 'projectsPlan', 'usageChart', 'usageMeter']}>{children}</SegmentMessages>;
}
