import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectSettingsLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['trash', 'functionsSettings', 'projectSettings', 'dataAccess']}>{children}</SegmentMessages>;
}
