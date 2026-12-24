'use client';

import { useTranslations } from 'next-intl';
import { useProject } from '@/contexts/project-context';
import { ProjectDetail } from '@/components/project-detail';

export default function ProjectOverviewPage() {
  const t = useTranslations('projectsOverview');
  const { project, loading } = useProject();

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!project) {
    return <p className="text-muted-foreground">{t('notFound')}</p>;
  }

  return <ProjectDetail project={project} />;
}
