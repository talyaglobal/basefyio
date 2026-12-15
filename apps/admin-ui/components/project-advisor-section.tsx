'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveArea, useLiveProjectRefresh } from '@/lib/use-live-refresh';
import Link from 'next/link';
import type {
  CloudBackupItem,
  Project,
  ProjectSupabaseImportLog,
  GitHubIntegration,
  VercelIntegration,
} from '@/lib/types';
import { Button } from '@/components/ui/button';
import { StatusTile, IconTile } from '@/components/ui/icon-tile';
import { StatusDot } from '@/components/ui/badge';
import {
  Activity,
  DatabaseBackup,
  CheckCircle2,
  History,
  Plug,
  Table2,
  Database,
  Github,
  Lightbulb,
  Shield,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { cn, projectStatusLabel } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
}
import { api } from '@/lib/api';
import { userTableSnapshot } from '@/lib/user-tables';

type AdvisorCategory = 'SECURITY' | 'PERFORMANCE' | 'DATABASE' | 'AUTH' | 'INTEGRATIONS';

export interface AdvisorItem {
  id: string;
  category: AdvisorCategory;
  title: string;
  body: string;
  cta?: { label: string; href: string };
}

const categoryStyles: Record<
  AdvisorCategory,
  { bar: string; label: string; icon: typeof Shield }
> = {
  SECURITY: {
    bar: 'bg-warning',
    label: 'text-warning-text',
    icon: Shield,
  },
  PERFORMANCE: {
    bar: 'bg-chart-4',
    label: 'text-chart-4',
    icon: Zap,
  },
  DATABASE: {
    bar: 'bg-brand',
    label: 'text-brand-text',
    icon: Database,
  },
  AUTH: {
    bar: 'bg-success',
    label: 'text-success-text',
    icon: Users,
  },
  INTEGRATIONS: {
    bar: 'bg-gold',
    label: 'text-gold-text',
    icon: Sparkles,
  },
};

function classifyWarning(text: string): AdvisorCategory {
  const t = text.toLowerCase();
  if (
    t.includes('rls') ||
    t.includes('permission') ||
    t.includes('security') ||
    t.includes('jwt') ||
    t.includes('unauthorized') ||
    t.includes('403')
  ) {
    return 'SECURITY';
  }
  if (t.includes('timeout') || t.includes('slow') || t.includes('rate')) {
    return 'PERFORMANCE';
  }
  return 'DATABASE';
}

export function buildAdvisorItems(
  project: Project,
  importLog: ProjectSupabaseImportLog | null,
  basePath: string,
): AdvisorItem[] {
  const items: AdvisorItem[] = [];

  if (project.status === 'PAUSED') {
    items.push({
      id: 'state-deactivated',
      category: 'PERFORMANCE',
      title: 'Project is deactivated',
      body: 'Its API, sign-in, storage and realtime do not answer until it is activated again.',
    });
  }

  const hasImport = !!importLog?.completedAt || !!project.lastImportAt || (importLog?.database.tables ?? 0) > 0;

  if (!hasImport) {
    items.push({
      id: 'no-import',
      category: 'INTEGRATIONS',
      title: 'Import from Supabase',
      body: 'Copy tables, auth users, and storage from your Supabase project into basefyio for a hosted mirror.',
      cta: { label: 'Connection & import', href: `${basePath}/connect` },
    });
  }

  if (importLog?.database.failedTables?.length) {
    for (const table of importLog.database.failedTables.slice(0, 3)) {
      items.push({
        id: `fail-${table}`,
        category: 'DATABASE',
        title: `Table “${table}” failed to import`,
        body: 'Check Supabase RLS, service role access, or add the database password on re-import for direct Postgres copy.',
        cta: { label: 'Re-import', href: basePath },
      });
    }
  }

  if (importLog && importLog.auth.skipped > 0) {
    items.push({
      id: 'auth-skipped',
      category: 'AUTH',
      title: `${importLog.auth.skipped} auth user(s) skipped`,
      body: 'Users that already exist in this project or lack an email are skipped. Review import warnings for details.',
      cta: { label: 'Auth settings', href: `${basePath}/auth` },
    });
  }

  if (importLog?.warnings?.length) {
    importLog.warnings.slice(0, 6).forEach((w, i) => {
      const cat = classifyWarning(w);
      const short =
        w.length > 140 ? `${w.slice(0, 137)}…` : w;
      items.push({
        id: `warn-${i}-${w.slice(0, 24)}`,
        category: cat,
        title:
          cat === 'SECURITY'
            ? 'Security / access note'
            : cat === 'PERFORMANCE'
              ? 'Import performance note'
              : 'Import note',
        body: short,
        cta: { label: 'View log', href: `${basePath}/logs` },
      });
    });
  }

  if (!project.github?.connected) {
    items.push({
      id: 'github',
      category: 'INTEGRATIONS',
      title: 'Connect GitHub',
      body: 'Link a repository to track commits and enable deploy workflows from the Integrations page.',
      cta: { label: 'Integrations', href: `${basePath}/integrations` },
    });
  }

  if (!project.vercel?.connected) {
    items.push({
      id: 'vercel',
      category: 'INTEGRATIONS',
      title: 'Connect Vercel',
      body: 'See deployment status next to your project and open the Vercel dashboard in one click.',
      cta: { label: 'Integrations', href: `${basePath}/integrations` },
    });
  }

  return items.slice(0, 18);
}

function VercelMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 76 65" fill="currentColor" aria-hidden xmlns="http://www.w3.org/2000/svg">
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

function githubLinkTarget(g: GitHubIntegration): string {
  if (g.repoUrl?.trim()) return g.repoUrl.trim();
  if (g.owner && g.repo) return `https://github.com/${g.owner}/${g.repo}`;
  return '';
}

function githubDisplayName(g: GitHubIntegration): string {
  if (g.owner && g.repo) return `${g.owner}/${g.repo}`;
  if (g.repo) return g.repo;
  return 'GitHub';
}

function vercelLinkTarget(v: VercelIntegration): string {
  return (v.projectUrl || v.dashboardUrl || '').trim();
}

function vercelDisplayName(v: VercelIntegration): string {
  return (v.projectName || v.projectId || 'Vercel').trim();
}

export function ProjectAdvisorSection({
  project,
  importLog,
  githubIntegration,
  vercelIntegration,
}: {
  project: Project;
  importLog: ProjectSupabaseImportLog | null;
  /** Fresh GitHub status from API when available (falls back to `project.github`). */
  githubIntegration?: GitHubIntegration | null;
  vercelIntegration?: VercelIntegration | null;
}) {
  const [liveGh, setLiveGh] = useState<GitHubIntegration | null>(null);
  const [liveVc, setLiveVc] = useState<VercelIntegration | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<string | null | undefined>(undefined);
  // The project record does not always carry the connection state, so ask the integrations themselves.
  const loadTiles = useCallback(() => {
    api.integrations.getGitHub(project.id).then((s) => setLiveGh(s as GitHubIntegration)).catch(() => {});
    api.integrations.getVercel(project.id).then((s) => setLiveVc(s as VercelIntegration)).catch(() => {});
    api.projects
      .listCloudBackups(project.id)
      .then((list: CloudBackupItem[]) => {
        const times = list.map((b) => b.takenAt ?? b.lastModified).filter(Boolean).sort();
        setLastBackupAt(times.length ? times[times.length - 1] : null);
      })
      .catch(() => setLastBackupAt(null));
  }, [project.id]);
  useEffect(() => { loadTiles(); }, [loadTiles]);
  useLiveArea({ project: project.id }, ['integrations', 'backups', 'export', 'pitr'], loadTiles);
  useLiveProjectRefresh(project.id, ['project_backup', 'project_export.'], loadTiles);
  const gh = liveGh ?? githubIntegration ?? project.github;
  const vc = liveVc ?? vercelIntegration ?? project.vercel;
  const base = `/dashboard/projects/${project.id}`;
  const integrationsPath = `${base}/integrations`;

  // The card shows the database as it is now; the import log is a separate, labelled line.
  const [liveTables, setLiveTables] = useState<{ count: number; rows: number } | null>(null);
  const loadTables = useCallback(() => {
    api.projects
      .tables(project.id)
      .then((t) => setLiveTables(userTableSnapshot(t)))
      .catch(() => setLiveTables(null));
  }, [project.id]);
  useEffect(() => { loadTables(); }, [loadTables]);
  useLiveProjectRefresh(project.id, ['table.', 'sql.changed'], loadTables, 1500);

  const items = useMemo(
    () =>
      buildAdvisorItems(
        project,
        importLog,
        `/dashboard/projects/${project.id}`,
      ),
    [project, importLog],
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4" data-tour="project-overview-summary">
        <StatusTile
          icon={DatabaseBackup}
          tone="success"
          label="Last backup"
          href={`${base}/backup`}
          value={lastBackupAt === undefined ? '…' : lastBackupAt ? ago(lastBackupAt) : 'No backup yet'}
          sub={lastBackupAt ? formatDateTime(lastBackupAt) : undefined}
        />
        <StatusTile
          icon={History}
          tone="info"
          label="Last import"
          href={`${base}/connect`}
          value={
            importLog?.completedAt || project.lastImportAt
              ? formatDateTime((importLog?.completedAt ?? project.lastImportAt)!)
              : '—'
          }
        />
        <StatusTile icon={Plug} tone="gold" label="Integrations" href={integrationsPath}>
          {gh?.connected || vc?.connected ? (
            <div className="mt-2 flex flex-col gap-1 text-body font-medium text-foreground">
              {gh?.connected && (
                <span className="flex min-w-0 items-center gap-2">
                  <Github className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{githubDisplayName(gh)}</span>
                </span>
              )}
              {vc?.connected && (
                <span className="flex min-w-0 items-center gap-2">
                  <VercelMark className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{vercelDisplayName(vc)}</span>
                </span>
              )}
            </div>
          ) : (
            <p className="mt-2 text-title text-muted-foreground">None linked</p>
          )}
        </StatusTile>
        <StatusTile
          icon={Table2}
          tone="brand"
          label="Data snapshot"
          href={`${base}/tables`}
          value={
            liveTables
              ? `${liveTables.count.toLocaleString('en-US')} ${liveTables.count === 1 ? 'table' : 'tables'} · ~${liveTables.rows.toLocaleString('en-US')} rows`
              : '—'
          }
          sub={
            importLog
              ? `Last import: ${importLog.database.tables} tables · ${importLog.database.rows.toLocaleString('en-US')} rows copied`
              : undefined
          }
        />
      </div>

      <div className="overflow-hidden rounded-md border bg-card" data-tour="project-overview-advisor">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-subtle px-4 py-3">
          <div className="flex items-center gap-2.5">
            <IconTile icon={Lightbulb} tone="gold" size="sm" />
            <h2 className="text-title-sm">Advisor</h2>
            <span className="rounded-xs border border-gold-border bg-gold-subtle px-2 py-0.5 text-xs font-medium text-gold-text">
              {items.length} {items.length === 1 ? 'item' : 'items'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5" />
            Suggestions for this project
          </div>
        </div>

        {items.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-8 text-sm text-muted-foreground">
            <IconTile icon={CheckCircle2} tone="success" size="lg" />
            <div>
              <p className="font-medium text-foreground">No issues detected</p>
              <p className="mt-0.5 text-xs">
                Import data and connect integrations to get deeper checks. Re-import after
                changing Supabase to refresh this list.
              </p>
            </div>
          </div>
        ) : (
          <div className="flex gap-3 overflow-x-auto p-4 pb-5">
            {items.map((item) => {
              const cfg = categoryStyles[item.category];
              const Icon = cfg.icon;
              return (
                <article
                  key={item.id}
                  className="flex w-[min(100%,280px)] shrink-0 flex-col rounded-lg border bg-background"
                >
                  <div
                    className={cn('h-1 w-full rounded-t-lg', cfg.bar)}
                    aria-hidden
                  />
                  <div className="flex flex-1 flex-col p-3 pt-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <Icon className={cn('h-3 w-3', cfg.label)} />
                      <span className={cfg.label}>{item.category.charAt(0) + item.category.slice(1).toLowerCase()}</span>
                    </div>
                    <h3 className="mt-2 text-sm font-semibold leading-snug">
                      {item.title}
                    </h3>
                    <p className="mt-1.5 flex-1 text-xs leading-relaxed text-muted-foreground">
                      {item.body}
                    </p>
                    {item.cta && (
                      <Button variant="secondary" size="sm" className="mt-3 h-8 w-full text-xs" asChild>
                        <Link href={item.cta.href}>{item.cta.label}</Link>
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
