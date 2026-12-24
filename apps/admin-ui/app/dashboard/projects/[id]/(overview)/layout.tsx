import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

// The folder (overview) is not part of the address: it keeps this layout off the other pages of a project.
export default function ProjectOverviewLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['projectsOverview', 'projectsPlan', 'trash', 'advisorSection', 'usageChart']}>{children}</SegmentMessages>;
}
