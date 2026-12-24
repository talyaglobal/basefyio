'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { OrganizationProject } from '@/lib/types';
import { useOrganization } from '@/contexts/organization-context';
import { projectStatusText } from '@/lib/project-status';
import { cn, projectStatusBadgeClass } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';

export default function OrganizationProjectsPage() {
  const { organization } = useOrganization();
  const t = useTranslations('org.projects');
  const tState = useTranslations('common.projectState');
  const [projects, setProjects] = useState<OrganizationProject[] | null>(null);

  useEffect(() => {
    if (!organization) return;
    let cancelled = false;
    api.organizations
      .projects(organization.organizationId)
      .then((list) => {
        if (!cancelled) setProjects(list);
      })
      .catch(() => {
        if (!cancelled) setProjects([]);
      });
    return () => {
      cancelled = true;
    };
  }, [organization?.organizationId]);

  if (!organization || projects === null) {
    return <div className="h-40 rounded-md border bg-muted/30" />;
  }

  if (projects.length === 0) {
    return (
      <div className="rounded-md border border-dashed p-10 text-center" data-tour="org-projects-list">
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
        <Button asChild size="sm" className="mt-4">
          <Link href="/dashboard/projects" data-tour="org-projects-create">{t('createFirst')}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full whitespace-nowrap text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground" data-tour="org-projects-list">
          <tr>
            <th className="px-4 py-2 font-medium">{t('project')}</th>
            <th className="px-4 py-2 font-medium">{t('status')}</th>
            <th className="px-4 py-2 font-medium">{t('database')}</th>
            <th className="px-4 py-2 font-medium">{t('created')}</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((p, i) => (
            <tr key={p.id} className="border-t hover:bg-accent/40">
              <td className="px-4 py-2">
                <Link href={`/dashboard/projects/${p.id}`} className="font-medium hover:underline" data-tour={i === 0 ? 'org-projects-open' : undefined}>
                  {p.name}
                </Link>
                <div className="text-xs text-muted-foreground">{p.slug}</div>
              </td>
              <td className="px-4 py-2">
                <span className={cn('rounded-xs px-2 py-0.5 text-xs font-medium', projectStatusBadgeClass(p.status))}>
                  {projectStatusText(p.status, tState)}
                </span>
              </td>
              <td className="px-4 py-2 text-muted-foreground">{p.databaseType === 'NOSQL' ? t('document') : t('relational')}</td>
              <td className="px-4 py-2 text-muted-foreground">{formatDate(p.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
