import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectBackupLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['backups', 'backupExport']}>{children}</SegmentMessages>;
}
