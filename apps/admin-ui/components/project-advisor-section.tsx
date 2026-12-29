'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveArea, useLiveProjectRefresh } from '@/lib/use-live-refresh';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import type { Translator } from '@/lib/i18n/translator';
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
  Github,
  Lightbulb,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/format';

function ago(iso: string, t: Translator<'advisorSection.ago'>): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return t('now');
  const m = Math.round(s / 60);
  if (m < 90) return t('minutes', { count: m });
  const h = Math.round(m / 60);
  if (h < 36) return t('hours', { count: h });
  return t('days', { count: Math.round(h / 24) });
}
import { api } from '@/lib/api';
import { userTableSnapshot } from '@/lib/user-tables';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

type AdvisorCategory = 'SECURITY' | 'PERFORMANCE' | 'DATABASE' | 'AUTH' | 'INTEGRATIONS';

export interface AdvisorItem {
  id: string;
  category: AdvisorCategory;
  title: string;
  body: string;
  cta?: { label: string; href: string };
}

// Severity of each category, shown as an 8px dot: red for security, orange for database and
// performance notes, blue for suggestions. Gold is never a severity colour.
const categoryStyles: Record<AdvisorCategory, string> = {
  SECURITY: 'text-danger',
  PERFORMANCE: 'text-warning',
  DATABASE: 'text-warning',
  AUTH: 'text-primary',
  INTEGRATIONS: 'text-primary',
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
  t: Translator<'advisorSection.items'>,
  /** A line of the import log in the language of the interface. */
  shown: (line: string) => string = (line) => line,
): AdvisorItem[] {
  const items: AdvisorItem[] = [];

  if (project.status === 'PAUSED') {
    items.push({
      id: 'state-deactivated',
      category: 'PERFORMANCE',
      title: t('deactivated.title'),
      body: t('deactivated.body'),
    });
  }

  const hasImport = !!importLog?.completedAt || !!project.lastImportAt || (importLog?.database.tables ?? 0) > 0;

  if (!hasImport) {
    items.push({
      id: 'no-import',
      category: 'INTEGRATIONS',
      title: t('noImport.title'),
      body: t('noImport.body'),
      cta: { label: t('noImport.action'), href: `${basePath}/connect` },
    });
  }

  if (importLog?.database.failedTables?.length) {
    for (const table of importLog.database.failedTables.slice(0, 3)) {
      items.push({
        id: `fail-${table}`,
        category: 'DATABASE',
        title: t('tableFailed.title', { table }),
        body: t('tableFailed.body'),
        cta: { label: t('tableFailed.action'), href: basePath },
      });
    }
  }

  if (importLog && importLog.auth.skipped > 0) {
    items.push({
      id: 'auth-skipped',
      category: 'AUTH',
      title: t('usersSkipped.title', { count: String(importLog.auth.skipped) }),
      body: t('usersSkipped.body'),
      cta: { label: t('usersSkipped.action'), href: `${basePath}/auth` },
    });
  }

  if (importLog?.warnings?.length) {
    importLog.warnings.slice(0, 6).forEach((w, i) => {
      const cat = classifyWarning(w);
      const line = shown(w);
      const short =
        line.length > 140 ? `${line.slice(0, 137)}…` : line;
      items.push({
        id: `warn-${i}-${w.slice(0, 24)}`,
        category: cat,
        title: t(
          cat === 'SECURITY' ? 'warning.security' : cat === 'PERFORMANCE' ? 'warning.performance' : 'warning.other',
        ),
        body: short,
        cta: { label: t('warning.action'), href: `${basePath}/logs` },
      });
    });
  }

  if (!project.github?.connected) {
    items.push({
      id: 'github',
      category: 'INTEGRATIONS',
      title: t('github.title'),
      body: t('github.body'),
      cta: { label: t('github.action'), href: `${basePath}/integrations` },
    });
  }

  if (!project.vercel?.connected) {
    items.push({
      id: 'vercel',
      category: 'INTEGRATIONS',
      title: t('vercel.title'),
      body: t('vercel.body'),
      cta: { label: t('vercel.action'), href: `${basePath}/integrations` },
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
  const t = useTranslations('advisorSection');
  const format = useFormatter();
  const tItems = useTranslations('advisorSection.items');
  const tAgo = useTranslations('advisorSection.ago');
  const serverTexts = useServerTexts(!!importLog?.warnings?.length);
  const [liveGh, setLiveGh] = useState<GitHubIntegration | null>(null);
  const [liveVc, setLiveVc] = useState<VercelIntegration | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<string | null | undefined>(undefined);
  const backupTime = lastBackupAt && lastBackupAt !== 'unknown' ? lastBackupAt : null;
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
      // A failed check is not "no backup": keep the last known time, or say that it is unknown.
      .catch(() => setLastBackupAt((known) => known ?? 'unknown'));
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
        // The same connection state as the tile above, so a linked repository is not suggested again.
        { ...project, github: gh ?? undefined, vercel: vc ?? undefined },
        importLog,
        `/dashboard/projects/${project.id}`,
        tItems,
        (line) => serverTexts.line(line, importLog?.textCodes),
      ),
    [project, importLog, gh, vc, tItems, serverTexts],
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4" data-tour="project-overview-summary">
        <StatusTile
          icon={DatabaseBackup}
          tone="success"
          label={t('tiles.lastBackup')}
          href={`${base}/backup`}
          value={lastBackupAt === undefined ? '…' : lastBackupAt === 'unknown' ? t('tiles.checkFailed') : backupTime ? ago(backupTime, tAgo) : t('tiles.noBackup')}
          sub={backupTime ? formatDateTime(backupTime) : undefined}
        />
        <StatusTile
          icon={History}
          tone="info"
          label={t('tiles.lastMigration')}
          href={integrationsPath}
          value={
            importLog?.completedAt || project.lastMigrationAt || project.lastImportAt
              ? formatDateTime((importLog?.completedAt ?? project.lastMigrationAt ?? project.lastImportAt)!)
              : '—'
          }
        />
        <StatusTile icon={Plug} tone="brand" label={t('tiles.integrations')} href={integrationsPath}>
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
            <p className="mt-2 text-title text-muted-foreground">{t('tiles.noneLinked')}</p>
          )}
        </StatusTile>
        <StatusTile
          icon={Table2}
          tone="brand"
          label={t('tiles.snapshot')}
          href={`${base}/tables`}
          value={
            liveTables
              ? t('tiles.snapshotValue', { tables: liveTables.count, rows: format.number(liveTables.rows) })
              : '—'
          }
          sub={
            importLog
              ? t('tiles.snapshotImport', {
                  tables: String(importLog.database.tables),
                  rows: format.number(importLog.database.rows),
                })
              : undefined
          }
        />
      </div>

      <div className="overflow-hidden rounded-md border bg-card" data-tour="project-overview-advisor">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-subtle px-4 py-3">
          <div className="flex items-center gap-2.5">
            <IconTile icon={Lightbulb} tone="brand" size="sm" />
            <h2 className="text-title-sm">{t('card.title')}</h2>
            <span className="rounded-xs border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {t('card.count', { count: items.length })}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5" />
            {t('card.subtitle')}
          </div>
        </div>

        {items.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-8 text-sm text-muted-foreground">
            <IconTile icon={CheckCircle2} tone="success" size="lg" />
            <div>
              <p className="font-medium text-foreground">{t('card.noneTitle')}</p>
              <p className="mt-0.5 text-xs">
                {t('card.noneHint')}
              </p>
            </div>
          </div>
        ) : (
          <ul className="divide-y">
            {items.map((item) => {
              return (
                <li key={item.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <svg
                      viewBox="0 0 8 8"
                      className={cn('mt-1.5 size-2 shrink-0', categoryStyles[item.category])}
                      role="img"
                      aria-label={t(`marker.${item.category}.label`)}
                    >
                      <title>{t(`marker.${item.category}.title`)}</title>
                      <circle cx="4" cy="4" r="4" fill="currentColor" />
                    </svg>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-body-sm font-medium text-foreground">{item.title}</h3>
                      <p className="mt-0.5 break-words text-body-sm text-muted-foreground">{item.body}</p>
                    </div>
                  </div>
                  {item.cta && (
                    <Button variant="outline" size="sm" className="shrink-0 self-start sm:self-center" asChild>
                      <Link href={item.cta.href}>{item.cta.label}</Link>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
