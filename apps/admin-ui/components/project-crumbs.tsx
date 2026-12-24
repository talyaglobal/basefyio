'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronsUpDown, GitBranch, Plug } from 'lucide-react';
import { ConnectionStringsView } from '@/components/connection-strings-lazy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ProjectProvider } from '@/contexts/project-context';
import { openBranch } from '@/lib/open-project';
import type { Project } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * The branch of the open project, as a link to its Branches page: a crumb of the header, and of the
 * project bar on a phone (`compact`: the name alone).
 */
export function BranchCrumb({ project, compact = false, className }: { project: Project; compact?: boolean; className?: string }) {
  const t = useTranslations('shell.header');
  const branch = openBranch(project);
  return (
    <Link
      href={`/dashboard/projects/${project.id}/branches`}
      data-tour={compact ? undefined : 'shell-branch'}
      title={`${t('branches')}: ${branch.name}`}
      className={cn(
        'flex h-control min-w-0 items-center gap-2 rounded-sm px-2 text-body-sm font-medium text-foreground transition-colors hover:bg-hover',
        className,
      )}
    >
      <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="sr-only">{t('branches')}</span>
      <span className="min-w-0 max-w-[120px] truncate">{branch.name}</span>
      {!compact && (
        <>
          <Badge variant={branch.preview ? 'info' : 'warning'} icon={false} className="hidden shrink-0 xl:inline-flex">
            {branch.preview ? t('preview') : t('production')}
          </Badge>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground max-xl:hidden" aria-hidden />
        </>
      )}
    </Link>
  );
}

/** Opens the connection details of the open project. Where room is short the icon stands alone (`compact`). */
export function ConnectButton({ project, compact = false, className }: { project: Project; compact?: boolean; className?: string }) {
  const t = useTranslations('shell.header');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn('h-control-xs shrink-0 gap-1.5 px-3 text-xs', compact && 'h-8 w-8 px-0', className)}
        data-tour={compact ? undefined : 'shell-connect'}
        title={t('connectTo', { project: project.name })}
        onClick={() => setOpen(true)}
      >
        <Plug className="h-3.5 w-3.5" aria-hidden />
        <span className={compact ? 'sr-only' : 'max-xl:sr-only'}>{t('connect')}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* One capped column: the env block is wider than a phone and has to scroll inside its own box. */}
        <DialogContent className="max-h-[90vh] max-w-4xl grid-cols-[minmax(0,1fr)] overflow-y-auto">
          <DialogHeader className="px-6 sm:pl-0">
            <DialogTitle className="break-words">{t('connectTo', { project: project.name })}</DialogTitle>
          </DialogHeader>
          {/* The header sits outside the provider of the project pages; the details read the project from it. */}
          {open && (
            <ProjectProvider project={project} loading={false}>
              <ConnectionStringsView projectId={project.id} />
            </ProjectProvider>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
