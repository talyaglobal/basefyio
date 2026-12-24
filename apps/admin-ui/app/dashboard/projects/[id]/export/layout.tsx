import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectExportLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['backups', 'backupExport']}>{children}</SegmentMessages>;
}
