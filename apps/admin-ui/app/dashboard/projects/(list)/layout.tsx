import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

// The folder (list) is not part of the address: it keeps this layout off the pages of a project.
// `projectsPlan` is read by the plan summary in the create-project dialog.
export default function ProjectListLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['projects', 'projectsPlan', 'trash']}>{children}</SegmentMessages>;
}
