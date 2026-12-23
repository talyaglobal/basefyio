import type { ReactNode } from 'react';
import { ProjectShell } from '@/components/project-shell';
import { SegmentMessages } from '@/components/segment-messages';

export default function ProjectLayout({ children }: { children: ReactNode }) {
  return (
    <SegmentMessages namespaces={['projectShell', 'projectsSetup', 'importReport']}>
      <ProjectShell>{children}</ProjectShell>
    </SegmentMessages>
  );
}
