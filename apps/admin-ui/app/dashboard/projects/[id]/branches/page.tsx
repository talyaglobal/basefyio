'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/ui/page-header';
import { ProjectBranchesPanel } from '@/components/project-branches-panel';

export default function ProjectBranchesPage() {
  const t = useTranslations('branches');
  const { id } = useParams<{ id: string }>();
  return (
    <div className="space-y-6">
      <PageHeader title={t('pageTitle')} />
      <ProjectBranchesPanel projectId={id} />
    </div>
  );
}
