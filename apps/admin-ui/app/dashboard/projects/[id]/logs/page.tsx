'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { useActivityText } from '@/lib/i18n/use-activity-text';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import type { Project, ProjectActivityItem, TextCode } from '@/lib/types';
import {
  loadStoredSupabaseImportLog,
  mergeSupabaseImportLogSources,
  shouldShowSupabaseImportLog,
} from '@/lib/import-log-storage';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { uniqueById } from '@/lib/latest-request';
import { Input } from '@/components/ui/input';
import { CreateProjectDialog } from '@/components/create-project-dialog-lazy';
import { ProjectImportLogCard } from '@/components/project-import-log-card';
import { ProjectActivityTimeline } from '@/components/project-activity-timeline';
import { ScrollText } from 'lucide-react';
import { subscribebasefyioRealtime } from '@/lib/basefyio-realtime';
import type { RealtimeEventEnvelope } from '@/lib/realtime-types';
import { csvCell } from '@/lib/csv-download';
import { FormSelect } from '@/components/ui/form-select';
import { DateInput } from '@/components/ui/date-input';

const PAGE_SIZE = 50;

/** Event groups for the type filter: prefixes of the activity kinds. */
const KIND_FILTERS = [
  { value: '', label: 'all' },
  { value: 'sql.', label: 'sql' },
  { value: 'table.', label: 'table' },
  { value: 'auth', label: 'auth' },
  { value: 'storage.', label: 'storage' },
  { value: 'flow.', label: 'flow' },
  { value: 'functions.', label: 'functions' },
  { value: 'embeddings.', label: 'embeddings' },
  { value: 'project', label: 'project' },
  { value: 'collection.', label: 'collection' },
] as const;

export default function ProjectLogsPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const t = useTranslations('projectLogs');
  const tErrors = useTranslations('errors');
  // Only starts the download of the texts beside that of the rows; the timeline writes them.
  useActivityText();
  // Read through a ref by the live subscription, so that a new translator does not subscribe again.
  const text = useRef(t);
  text.current = t;
  const [project, setProject] = useState<Project | null>(null);
  const [activity, setActivity] = useState<ProjectActivityItem[]>([]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [page, setPage] = useState(1);
  const filtered = !!(query || kind || from || to);
  const [exporting, setExporting] = useState(false);

  /** CSV of the events the current filters match, newest first, at most 5,000 (#27). */
  async function exportCsv() {
    setExporting(true);
    try {
      let rows: ProjectActivityItem[] = [];
      for (let p = 1; p <= 10; p++) {
        const a = await api.projects.listActivity(id, { page: p, limit: 500, q: query, kind, from, to });
        // Events that arrive during the export move the pages: list each one once.
        rows = uniqueById([...rows, ...a.items]);
        if (p >= a.totalPages) break;
      }
      // csvCell also neutralises formula cells (#586): titles and details carry user input.
      const cell = (v: unknown) => csvCell(v == null ? '' : String(v));
      const csv = [
        ['time', 'type', 'title', 'detail', 'by'].join(','),
        ...rows.map((r) => [r.createdAt, r.kind, r.title, r.detail ?? '', r.actorName ?? r.userId ?? 'System'].map(cell).join(',')),
      ].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `project-logs-${id}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(t('exported', { count: rows.length, capped: rows.length >= 5000 ? 'yes' : 'no' }));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('exportFailed') }));
    } finally {
      setExporting(false);
    }
  }
  const topRef = useRef<HTMLElement | null>(null);

  // Debounced server-side search over the whole history (#27).
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);
  const [totalPages, setTotalPages] = useState(1);
  const [totalActivity, setTotalActivity] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ failure: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [activityLoading, setActivityLoading] = useState(false);
  const [reimportOpen, setReimportOpen] = useState(false);

  // Initial: project + first page of activity in parallel.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      api.projects.get(id),
      api.projects.listActivity(id, { page: 1, limit: PAGE_SIZE }),
    ])
      .then(([p, a]) => {
        if (!cancelled) {
          setProject(p);
          setActivity(a.items);
          setTotalPages(a.totalPages);
          setTotalActivity(a.total);
          setPage(a.page);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          // Gone or not ours: back to the list. Anything else may pass, so stay and offer another try.
          if (err?.status === 403 || err?.status === 404) {
            toast.error(errorText(err, tErrors));
            router.push('/dashboard/projects');
          } else setLoadError({ failure: err });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, router, attempt, tErrors]);

  // Live updates: subscribe to the project channel and prepend new activity
  // events as they happen. We only mutate the list on page 1 — on deeper
  // pages the user is reading historical events and a live insert would push
  // their cursor around. Total + totalPages get bumped regardless so the
  // pagination header stays accurate.
  // Stable refs so the realtime subscription doesn't re-subscribe on every state change
  const pageRef = useRef(page);
  pageRef.current = page;
  const totalActivityRef = useRef(totalActivity);
  totalActivityRef.current = totalActivity;
  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;

  useEffect(() => {
    if (loading || !project) return;
    const unsubscribe = subscribebasefyioRealtime(
      `project:${id}`,
      (event: RealtimeEventEnvelope) => {
        if (event.entityType !== 'project_activity') return;
        if (event.action !== 'activity_appended') return;
        const payload = (event.payload || {}) as {
          kind?: string;
          title?: string;
          detail?: string | null;
          actorName?: string;
          titleCode?: TextCode;
          detailCode?: TextCode;
        };
        const newItem: ProjectActivityItem = {
          id: event.entityId,
          kind: payload.kind || 'unknown',
          title: payload.title || text.current('noTitle'),
          detail: payload.detail ?? null,
          titleCode: payload.titleCode,
          detailCode: payload.detailCode,
          metadata: null,
          createdAt: event.emittedAt,
          userId: event.actorUserId ?? null,
          actorName: payload.actorName,
        };
        // A filtered view is refetched instead; a live row may not match it.
        if (filteredRef.current) return;
        setTotalActivity((n) => n + 1);
        setTotalPages(() => Math.max(1, Math.ceil((totalActivityRef.current + 1) / PAGE_SIZE)));
        if (pageRef.current !== 1) return;
        setActivity((prev) => {
          if (prev.some((p) => p.id === newItem.id)) return prev;
          return [newItem, ...prev].slice(0, PAGE_SIZE);
        });
      },
    );
    return () => {
      unsubscribe?.();
    };
  }, [id, loading, project]);

  // Whenever the page number changes (after initial load), fetch that page.
  // Skip the very first render so we don't double-fetch alongside the initial
  // load above. Activity is already populated from the initial bundle.
  useEffect(() => {
    if (loading) return; // initial load handles page 1
    let cancelled = false;
    setActivityLoading(true);
    api.projects
      .listActivity(id, { page, limit: PAGE_SIZE, q: query, kind, from, to })
      .then((a) => {
        if (cancelled) return;
        setActivity(a.items);
        setTotalPages(a.totalPages);
        setTotalActivity(a.total);
        topRef.current?.scrollIntoView({ block: 'start' });
      })
      .catch((err) => {
        if (!cancelled) toast.error(errorText(err, tErrors));
      })
      .finally(() => {
        if (!cancelled) setActivityLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Intentionally exclude `loading` — only page, filter or refresh changes refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, page, query, kind, from, to, reloadTick]);

  if (loadError) {
    return (
      <Alert
        variant="danger"
        title={t('loadFailedTitle')}
        action={<Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{t('tryAgain')}</Button>}
      >
        {errorText(loadError.failure, tErrors, { fallback: t('loadFailed') })}
      </Alert>
    );
  }

  if (loading || !project) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  const importLog = mergeSupabaseImportLogSources(
    project.supabaseImportLog,
    loadStoredSupabaseImportLog(project.id),
  );
  const importLogFromBrowser =
    (project.supabaseImportLog === null || project.supabaseImportLog === undefined) &&
    importLog !== null;
  const showImportLog = importLog && shouldShowSupabaseImportLog(importLog);
  const pagedActivity = activity;
  const safePage = Math.min(page, totalPages);

  return (
    <div className="flex w-full max-w-full min-w-0 flex-col gap-8 overflow-x-hidden pb-8">
      <PageHeader
        className="shrink-0"
        title={t('title')}
        description={t('description')}
      />

      <section ref={topRef} className="scroll-mt-4 rounded-lg border bg-card p-5">
        <h2 className="text-sm font-semibold text-foreground">{t('activity')}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('summary', { count: totalActivity })}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2" data-tour="project-logs-filter">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchLabel')}
            className="max-w-sm"
          />
          <FormSelect
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setPage(1);
            }}
            aria-label={t('typeLabel')}
            className="h-9"
>
            {KIND_FILTERS.map((k) => (
              <option key={k.value} value={k.value}>
                {t(`kind.${k.label}`)}
              </option>
            ))}
          </FormSelect>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            {t('from')}
            <DateInput aria-label={t('fromLabel')} value={from} onChange={(v) => { setFrom(v); setPage(1); }} />
          </label>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            {t('to')}
            <DateInput aria-label={t('toLabel')} value={to} onChange={(v) => { setTo(v); setPage(1); }} />
          </label>
          <Button type="button" variant="outline" size="sm" onClick={() => setReloadTick((n) => n + 1)}>
            {t('refresh')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting} data-tour="project-logs-export">
            {exporting ? t('exporting') : t('export')}
          </Button>
          {filtered && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('');
                setQuery('');
                setKind('');
                setFrom('');
                setTo('');
                setPage(1);
              }}
            >
              {t('clearFilters')}
            </Button>
          )}
          <p className="ml-auto text-xs text-muted-foreground">
            {t(filtered ? 'matching' : 'total', { count: totalActivity })}
          </p>
        </div>
        <div className="relative mt-4" data-tour="project-logs-timeline">
          {activityLoading && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-card/60">
              <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
            </div>
          )}
          <ProjectActivityTimeline
            items={pagedActivity}
            emptyText={filtered ? t('emptyFiltered') : undefined}
          />
        </div>
        <div className="mt-4 flex items-center justify-between gap-2" data-tour="project-logs-pager">
          <p className="text-xs text-muted-foreground">
            {t('page', { page: String(safePage), total: String(totalPages) })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              {t('previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              {t('next')}
            </Button>
          </div>
        </div>
      </section>

      {showImportLog ? (
        <section className="flex min-h-0 min-w-0 flex-col gap-2" data-tour="project-logs-import-detail">
          <h2 className="text-sm font-semibold text-foreground">
            {t('importDetail')}
          </h2>
          <ProjectImportLogCard
            importLog={importLog}
            importLogFromBrowser={importLogFromBrowser}
            onReimport={() => setReimportOpen(true)}
            projectId={project.id}
            projectName={project.name}
            expandedLayout
            fillParentHeight
            className="min-h-[320px]"
          />
        </section>
      ) : null}

      <CreateProjectDialog
        open={reimportOpen}
        onOpenChange={setReimportOpen}
        onCreated={() => router.refresh()}
        teamId={project.teamId}
        reimportTarget={
          reimportOpen ? { projectId: project.id, projectName: project.name } : null
        }
      />
    </div>
  );
}
