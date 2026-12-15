'use client';

import { useParams } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';
import { ProjectBranchesPanel } from '@/components/project-branches-panel';

export default function ProjectBranchesPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="space-y-6">
      <PageHeader title="Branches" />
      <ProjectBranchesPanel projectId={id} />
    </div>
  );
}
