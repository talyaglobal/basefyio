'use client';

import { copyText } from '@/lib/copy-text';
import { browserStores, stripStoredQueryResults } from '@/lib/query-storage';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { errorText } from '@/lib/i18n/error-text';
import { useRunShortcutLabel } from '@/lib/run-shortcut';
import * as XLSX from 'xlsx';
import { downloadCsv } from '@/lib/csv-download';
import { formatDateTime } from '@/lib/format';
import { api } from '@/lib/api';
import { rowsForJson } from '@/lib/result-json';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { separateRunSummary, separateRunToast, skippedStatements, statementOutcome } from '@/lib/sql-separate-run';
import type { SqlResult } from '@/lib/types';
import { Button } from '@/components/ui/button';
import {
  Play, Loader2, Trash2, Copy, Check, Plus, X, FileDown, FileUp, Square, AlignLeft, History, Bookmark, Save, Sparkles,
} from 'lucide-react';
import { checkSqlFile, normalizeSqlText } from '@/lib/sql-file';
import { formatSql } from '@/lib/sql-format';
import { useTabRuns } from '@/lib/tab-runs';
import {
  buildSqlAssistPrompt,
  collapseHistory,
  isCancelledRunError,
  newRunId,
  queryPreview,
  type SqlHistoryEntry,
  type SqlSavedQuery,
} from '@/lib/sql-workbench';
import { dispatchbasefyioAiMessage } from '@/lib/basefyio-ai-events';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface SqlEditorProps {
  projectId: string;
}

interface SqlTab {
  id: string;
  title: string;
  query: string;
  result: SqlResult | null;
  error: string | null;
  executedQuery?: string;
  /** Set when the tab was opened from, or saved as, a saved query (#41). */
  savedId?: string;
}

function renderResultTable(
  executed: string,
  fields?: { name: string; dataTypeId: number }[],
  rows?: Record<string, unknown>[],
) {
  if (!fields?.length) {
    return (
      <div className="rounded-md border bg-muted/30 p-4 text-sm text-muted-foreground">
        {executed}
      </div>
    );
  }
  return (
    <div className="max-h-[55vh] overflow-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-muted">
          <tr className="border-b bg-muted/50">
            {fields.map((field) => (
              <th key={field.name} className="px-4 py-2 text-left font-medium">
                {field.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(rows ?? []).map((row, i) => (
            <tr key={i} className="border-b last:border-0">
              {fields.map((field) => (
                <td key={field.name} className="px-4 py-2 font-mono">
                  {row[field.name] === null ? 'NULL' : typeof row[field.name] === 'object' ? JSON.stringify(row[field.name]) : String(row[field.name])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DEFAULT_QUERY = 'SELECT NOW();';

/**
 * Open SQL tabs live in sessionStorage, which belongs to one browser tab. The
 * localStorage copy only seeds a browser tab that has none yet; it is never
 * read back after that, so two browser tabs cannot overwrite each other's query.
 */
function readSavedTabs(key: string): string | null {
  for (const store of ['sessionStorage', 'localStorage'] as const) {
    try {
      const raw = window[store].getItem(key);
      if (raw) return raw;
    } catch {
      // storage can be blocked; fall through to the next one
    }
  }
  return null;
}

function writeSavedTabs(key: string, value: string) {
  for (const store of ['sessionStorage', 'localStorage'] as const) {
    try {
      window[store].setItem(key, value);
    } catch {
      // best effort: quota or private mode
    }
  }
}

function createTab(index: number): SqlTab {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: `SQL ${index}`,
    query: DEFAULT_QUERY,
    result: null,
    error: null,
  };
}

export function SqlEditor({ projectId }: SqlEditorProps) {
  const t = useTranslations('sqlWorkbench.sql');
  const tc = useTranslations('sqlWorkbench.common');
  const tSeparate = useTranslations('sqlWorkbench.sql.separate');
  const tErrors = useTranslations('errors');
  const runKey = useRunShortcutLabel();
  const storageKey = `basefyio_sql_editor_tabs_${projectId}`;
  const [tabs, setTabs] = useState<SqlTab[]>([createTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const runs = useTabRuns();
  const [copied, setCopied] = useState(false);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  // #41: cancel, history, saved queries.
  const [panel, setPanel] = useState<null | 'history' | 'saved'>(null);
  const [history, setHistory] = useState<SqlHistoryEntry[] | null>(null);
  const [saved, setSaved] = useState<SqlSavedQuery[] | null>(null);
  const [panelError, setPanelError] = useState<{ failure: unknown; kind: 'history' | 'saved' } | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saving, setSaving] = useState(false);

  // #71: older versions stored result rows; remove them from every project's saved tabs.
  useEffect(() => {
    stripStoredQueryResults(browserStores());
  }, []);

  useEffect(() => {
    try {
      const raw = readSavedTabs(storageKey);
      if (!raw) {
        const first = createTab(1);
        setTabs([first]);
        setActiveTabId(first.id);
        return;
      }
      const parsed = JSON.parse(raw) as { tabs: SqlTab[]; activeTabId: string };
      if (!parsed.tabs?.length) {
        const first = createTab(1);
        setTabs([first]);
        setActiveTabId(first.id);
        return;
      }
      setTabs(parsed.tabs);
      setActiveTabId(parsed.activeTabId || parsed.tabs[0].id);
    } catch {
      const first = createTab(1);
      setTabs([first]);
      setActiveTabId(first.id);
    }
  }, [storageKey]);

  useEffect(() => {
    if (!activeTabId || tabs.length === 0) return;
    // Result rows are table data: they stay in memory, never in browser storage
    // (size limit, and customer data should not linger on disk).
    const slim = tabs.map((t) => ({ ...t, result: null }));
    writeSavedTabs(storageKey, JSON.stringify({ tabs: slim, activeTabId }));
  }, [tabs, activeTabId, storageKey]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );

  const query = activeTab?.query ?? '';
  const result = activeTab?.result ?? null;
  const error = activeTab?.error ?? null;
  const running = runs.isRunning(activeTabId);
  const cancelling = runs.isCancelling(activeTabId);

  function escapeMarkdownCell(value: unknown): string {
    const text = value === null || value === undefined ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  }

  function buildMarkdownTable(sqlResult: SqlResult): string {
    if (!sqlResult.fields?.length) {
      return tc('executed');
    }
    const headers = sqlResult.fields.map((f) => f.name);
    const head = `| ${headers.join(' | ')} |`;
    const sep = `| ${headers.map(() => '---').join(' | ')} |`;
    const rows = (sqlResult.rows ?? []).map((row) => {
      const cells = headers.map((h) => escapeMarkdownCell((row as Record<string, unknown>)[h]));
      return `| ${cells.join(' | ')} |`;
    });
    return [head, sep, ...rows].join('\n');
  }

  function updateActiveTab(
    updater: (tab: SqlTab) => SqlTab,
  ) {
    if (!activeTabId) return;
    setTabs((prev) => prev.map((t) => (t.id === activeTabId ? updater(t) : t)));
  }

  function addTab() {
    const next = createTab(tabs.length + 1);
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
  }

  const fileInputRef = useRef<HTMLInputElement>(null);

  /** Open a .sql file (up to 2 MB) in a new tab. It is only loaded, never run (#295). */
  async function openSqlFile(file: File | undefined) {
    if (!file) return;
    const check = checkSqlFile(file);
    if (!check.ok) {
      toast.error(check.problem === 'tooBig' ? t('file.tooBig', { name: check.name, size: check.size }) : t('file.notSql', { name: check.name }));
      return;
    }
    try {
      const text = normalizeSqlText(await file.text());
      const next = { ...createTab(tabs.length + 1), title: check.title, query: text };
      setTabs((prev) => [...prev, next]);
      setActiveTabId(next.id);
      toast.success(t('opened', { name: file.name }));
    } catch {
      toast.error(t('readFailed', { name: file.name }));
    }
  }

  async function closeTab(tabId: string) {
    const tab = tabs.find((t) => t.id === tabId);
    const q = tab?.query.trim() ?? '';
    if (tab && (tab.result || (q !== '' && q !== DEFAULT_QUERY))) {
      const ok = await confirmDialog({
        title: tc('closeTabTitle'),
        description: tc('closeTabDescription', { title: tab.title }),
        confirmText: tc('closeTabConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (next.length === 0) {
        const first = createTab(1);
        setActiveTabId(first.id);
        return [first];
      }
      if (activeTabId === tabId) {
        const idx = prev.findIndex((t) => t.id === tabId);
        const fallback = next[Math.max(0, idx - 1)] ?? next[0];
        setActiveTabId(fallback.id);
      }
      return next;
    });
  }

  function startRenaming(tab: SqlTab) {
    setRenamingTabId(tab.id);
    setRenameValue(tab.title);
  }

  function commitRename(tabId: string) {
    const nextTitle = renameValue.trim();
    if (!nextTitle) {
      setRenamingTabId(null);
      setRenameValue('');
      return;
    }
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, title: nextTitle } : t)),
    );
    setRenamingTabId(null);
    setRenameValue('');
  }

  // Off by default: a script runs as one transaction (#325). Remembered per browser.
  const [separateStatements, setSeparateStatements] = useState(false);
  useEffect(() => {
    try {
      setSeparateStatements(localStorage.getItem('bf.sql.separateStatements') === '1');
    } catch {
      /* storage unavailable */
    }
  }, []);
  function toggleSeparate(next: boolean) {
    setSeparateStatements(next);
    try {
      localStorage.setItem('bf.sql.separateStatements', next ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }

  async function execute(page = 1, queryOverride?: string) {
    const q = queryOverride ?? query;
    if (!activeTab || !q.trim()) return;
    const tabId = activeTab.id;
    const runId = newRunId();
    if (!runs.start(tabId, runId)) return;
    if (page === 1) {
      updateActiveTab((t) => ({ ...t, error: null, result: null }));
    }
    try {
      const data = await api.sql.execute(
        projectId,
        q,
        // Another page of a result is that one query again, never the whole script.
        separateStatements && page === 1
          ? { separateStatements: true, runId }
          : { page, limit: 100, countTotal: page === 1, runId },
      );
      const separateNote = data.mode === 'separate' ? separateRunToast(data, tSeparate) : null;
      if (separateNote) toast.warning(separateNote);
      // Only page 1 counts rows; later pages carry the count forward.
      if (page > 1 && data.total == null && result?.total != null) {
        data.total = result.total;
        data.totalIsApprox = result.totalIsApprox;
      }
      updateActiveTab((t) => ({ ...t, result: data, executedQuery: q }));
    } catch (err: any) {
      if (isCancelledRunError(err)) {
        const note = t('cancelledError');
        updateActiveTab((tab) => ({ ...tab, error: note }));
        toast.message(t('cancelled'));
        return;
      }
      // Postgres says where it stopped; show the line and column with the message.
      const d = (err.details ?? {}) as { line?: number; column?: number; hint?: string; detail?: string };
      const text = errorText(err, tErrors);
      const message = d.line
        ? t('errorAt', { line: String(d.line), column: String(d.column ?? 1), message: text })
        : text;
      const extra = [d.detail, d.hint ? t('errorHint', { hint: d.hint }) : ''].filter(Boolean).join('\n');
      updateActiveTab((tab) => ({ ...tab, error: `${message}${extra ? `\n${extra}` : ''}` }));
      toast.error(text);
    } finally {
      runs.end(tabId);
      if (panel === 'history') void loadHistory();
    }
  }

  /** Stop the running query (#41). The run answers "Query cancelled." when it stops. */
  async function cancelRun() {
    const tabId = activeTabId;
    const runId = runs.beginCancel(tabId);
    if (!runId) return;
    try {
      const r = await api.sql.cancel(projectId, runId);
      if (!r.cancelled) toast.message(t('alreadyFinished'));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('cancelFailed') }));
      runs.cancelFailed(tabId);
    }
  }

  function formatQuery() {
    if (!query.trim()) return;
    const next = formatSql(query);
    if (next !== query) updateActiveTab((t) => ({ ...t, query: next }));
  }

  async function loadHistory() {
    setPanelError(null);
    try {
      setHistory(collapseHistory(await api.sql.history(projectId)));
    } catch (err) {
      setPanelError({ failure: err, kind: 'history' });
    }
  }

  async function loadSaved() {
    setPanelError(null);
    try {
      setSaved(await api.sql.listSaved(projectId));
    } catch (err) {
      setPanelError({ failure: err, kind: 'saved' });
    }
  }

  function togglePanel(next: 'history' | 'saved') {
    if (panel === next) {
      setPanel(null);
      return;
    }
    setPanel(next);
    if (next === 'history') void loadHistory();
    else void loadSaved();
  }

  /** Open a query from History or Saved in a new tab, so the open one is never overwritten. */
  function openInNewTab(title: string, text: string, savedId?: string) {
    const next = { ...createTab(tabs.length + 1), title, query: text, ...(savedId ? { savedId } : {}) };
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
  }

  function openSaveDialog() {
    if (!activeTab || !query.trim()) return;
    const current = activeTab.savedId ? saved?.find((x) => x.id === activeTab.savedId) : undefined;
    setSaveName(current?.name ?? activeTab.title);
    setSaveOpen(true);
  }

  async function saveQuery(asNew: boolean) {
    if (!activeTab) return;
    const name = saveName.trim();
    if (!name) {
      toast.error(t('nameRequired'));
      return;
    }
    setSaving(true);
    try {
      const row =
        activeTab.savedId && !asNew
          ? await api.sql.updateSaved(projectId, activeTab.savedId, name, query)
          : await api.sql.createSaved(projectId, name, query);
      updateActiveTab((t) => ({ ...t, savedId: row.id, title: row.name }));
      setSaveOpen(false);
      toast.success(activeTab.savedId && !asNew ? t('savedUpdated') : tc('querySaved'));
      void loadSaved();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('saveFailed') }));
    } finally {
      setSaving(false);
    }
  }

  async function deleteSaved(row: SqlSavedQuery) {
    const ok = await confirmDialog({
      title: tc('deleteSavedTitle'),
      description: t('deleteSavedDescription', { name: row.name }),
      confirmText: t('delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.sql.deleteSaved(projectId, row.id);
      setTabs((prev) => prev.map((t) => (t.savedId === row.id ? { ...t, savedId: undefined } : t)));
      setSaved((prev) => (prev ?? []).filter((x) => x.id !== row.id));
      toast.success(tc('savedDeleted'));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
    }
  }

  function askAi() {
    if (!query.trim()) return;
    dispatchbasefyioAiMessage({ message: buildSqlAssistPrompt(query, error), mode: 'ask' });
  }

  function goToPage(page: number) {
    if (!activeTab?.executedQuery) return;
    void execute(page, activeTab.executedQuery);
  }

  function copyResultAsMarkdown() {
    if (!result) return;
    void copyText(buildMarkdownTable(result), tc('resultCopiedMarkdown'));
  }

  function copyResultAsJson() {
    if (!result) return;
    const json = JSON.stringify(rowsForJson(result.rows as Record<string, unknown>[] | undefined, result.fields), null, 2);
    void copyText(json, tc('resultCopiedJson'));
  }

  function downloadResultAsCsv() {
    if (!result) return;
    if (!result.fields?.length) {
      toast.error(tc('nothingToExport'));
      return;
    }
    downloadCsv(
      `sql-result-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`,
      result.fields.map((f) => f.name),
      (result.rows ?? []) as Record<string, unknown>[],
    );
    toast.success(tc('csvDownloaded'));
  }

  function downloadResultAsExcel() {
    if (!result) return;
    if (!result.fields?.length) {
      toast.error(tc('nothingToExport'));
      return;
    }
    const headers = result.fields.map((f) => f.name);
    const rows = (result.rows ?? []).map((row) =>
      headers.map((h) => {
        const value = (row as Record<string, unknown>)[h];
        return value === null || value === undefined ? '' : value;
      }),
    );
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'SQL Result');
    XLSX.writeFile(
      workbook,
      `sql-result-${new Date().toISOString().replace(/[:.]/g, '-')}.xlsx`,
    );
    toast.success(tc('excelDownloaded'));
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!running) execute();
    } else if (e.shiftKey && e.altKey && (e.key === 'F' || e.key === 'f' || e.code === 'KeyF')) {
      e.preventDefault();
      formatQuery();
    } else if (e.key === 'Escape' && running) {
      e.preventDefault();
      void cancelRun();
    }
  }

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-md border bg-muted/30 p-1" data-tour="project-sql-tabs">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            onClick={() => setActiveTabId(tab.id)}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded px-2.5 py-1 text-xs ${
              tab.id === activeTabId ? 'bg-background font-medium' : 'text-muted-foreground hover:bg-muted'
            }`}
          >
            {renamingTabId === tab.id ? (
              <input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => commitRename(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename(tab.id);
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setRenamingTabId(null);
                    setRenameValue('');
                  }
                }}
                onClick={(e) => e.stopPropagation()}
                className="w-[140px] rounded border bg-background px-1.5 py-0.5 text-xs"
              />
            ) : (
              <button
                type="button"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startRenaming(tab);
                }}
                className="max-w-[140px] truncate text-left"
                title={tc('renameHint')}
              >
                {tab.title}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(tab.id);
              }}
              className="-m-1 rounded p-2 hover:bg-muted"
              aria-label={tc('closeTab', { title: tab.title })}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={addTab} data-tour="project-sql-new-tab" aria-label={t('newTab')} title={t('newTab')}>
          <Plus className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1 px-2 text-xs"
          onClick={() => fileInputRef.current?.click()}
          title={t('openFileTitle')}
          data-testid="sql-open-file"
        >
          <FileUp className="h-3.5 w-3.5" />
          {t('openFile')}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".sql,.psql,.pgsql,.txt,text/plain,application/sql"
          className="hidden"
          onChange={(e) => {
            void openSqlFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <label className="inline-flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={separateStatements}
            onChange={(e) => toggleSeparate(e.target.checked)}
            data-testid="sql-separate-statements"
          />
          {t('separately')}
        </label>
        <span>
          {separateStatements ? t('separateHint') : t('transactionHint')}
        </span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5" data-testid="sql-toolbar">
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={formatQuery}
          disabled={!query.trim()} title={t('formatTitle')} data-testid="sql-format">
          <AlignLeft className="h-3.5 w-3.5" />
          {t('format')}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={openSaveDialog}
          disabled={!query.trim()} title={t('saveTitle')} data-testid="sql-save">
          <Save className="h-3.5 w-3.5" />
          {tc('save')}
        </Button>
        <Button type="button" variant={panel === 'saved' ? 'secondary' : 'outline'} size="sm" className="h-7 gap-1 px-2 text-xs"
          onClick={() => togglePanel('saved')} aria-pressed={panel === 'saved'} data-testid="sql-saved-toggle">
          <Bookmark className="h-3.5 w-3.5" />
          {tc('savedQueries')}
        </Button>
        <Button type="button" variant={panel === 'history' ? 'secondary' : 'outline'} size="sm" className="h-7 gap-1 px-2 text-xs"
          onClick={() => togglePanel('history')} aria-pressed={panel === 'history'} data-testid="sql-history-toggle">
          <History className="h-3.5 w-3.5" />
          {t('history')}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={askAi}
          disabled={!query.trim()} title={error ? t('askErrorTitle') : t('askTitle')}
          data-testid="sql-ask-ai">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          {error ? t('fixWithAi') : t('askAi')}
        </Button>
      </div>

      {panel && (
        <div className="max-h-56 shrink-0 overflow-auto rounded-md border bg-muted/20 text-sm" data-testid={`sql-${panel}-panel`}>
          {panelError ? (
            <div role="alert" className="flex items-center justify-between gap-2 p-3 text-destructive">
              <span>{errorText(panelError.failure, tErrors, { fallback: t(panelError.kind === 'history' ? 'historyFailed' : 'savedFailed') })}</span>
              <Button size="sm" variant="outline" onClick={() => void (panel === 'history' ? loadHistory() : loadSaved())}>{t('tryAgain')}</Button>
            </div>
          ) : panel === 'history' ? (
            history === null ? (
              <div className="flex h-16 items-center justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            ) : history.length === 0 ? (
              <p className="p-3 text-muted-foreground">{t('noHistory')}</p>
            ) : (
              <ul className="divide-y">
                {history.map((h) => (
                  <li key={h.id}>
                    <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-left hover:bg-muted sm:flex-nowrap"
                      onClick={() => openInNewTab(t('history'), h.query)} title={t('openInNewTab')}>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${h.error ? 'bg-destructive' : 'bg-success'}`} aria-label={h.error ? t('failed') : t('succeeded')} />
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{queryPreview(h.query)}</span>
                      <span className="w-full pl-4 text-xs text-muted-foreground sm:w-auto sm:shrink-0 sm:pl-0">
                        {h.error ? t('failed') : h.rowCount != null ? t('rows', { count: h.rowCount }) : t('ok')}
                        {h.duration != null ? t('duration', { ms: String(h.duration) }) : ''} · {formatDateTime(h.createdAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : saved === null ? (
            <div className="flex h-16 items-center justify-center"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
          ) : saved.length === 0 ? (
            <p className="p-3 text-muted-foreground">{t('noSaved')}</p>
          ) : (
            <ul className="divide-y">
              {saved.map((row) => (
                <li key={row.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-muted">
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    onClick={() => openInNewTab(row.name, row.query, row.id)} title={t('openInNewTab')}>
                    <span className="shrink-0 font-medium">{row.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{queryPreview(row.query)}</span>
                  </button>
                  <Button type="button" variant="ghost" size="icon" className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => void deleteSaved(row)} aria-label={t('deleteRow', { name: row.name })}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogHeader>
            <DialogTitle>{activeTab?.savedId ? t('updateSaved') : tc('saveQuery')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="sql-save-name" className="text-sm font-medium">{tc('name')}</label>
            <Input id="sql-save-name" value={saveName} maxLength={200} autoFocus
              onChange={(e) => setSaveName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveQuery(false); } }} />
            <p className="text-xs text-muted-foreground">{t('sharedNote')}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)} disabled={saving}>{tc('cancel')}</Button>
            {activeTab?.savedId && (
              <Button variant="outline" onClick={() => void saveQuery(true)} disabled={saving}>{t('saveAsNew')}</Button>
            )}
            <Button onClick={() => void saveQuery(false)} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {activeTab?.savedId ? t('update') : tc('save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="relative shrink-0">
        <textarea
          value={query}
          onChange={(e) =>
            updateActiveTab((t) => ({
              ...t,
              query: e.target.value,
            }))
          }
          onKeyDown={handleKeyDown}
          className="h-[38vh] min-h-[260px] w-full resize-y rounded-md border bg-muted/30 p-4 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          aria-label={t('editorLabel')}
          placeholder="SELECT * FROM ..."
          data-tour="project-sql-editor"
          spellCheck={false}
        />
        <div className="absolute bottom-3 right-3 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              updateActiveTab((t) => ({ ...t, query: '', result: null, error: null }))
            }
            disabled={running || (!query && !result && !error)}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            {tc('clear')}
          </Button>
          {running && (
            <Button variant="outline" size="sm" onClick={() => void cancelRun()} disabled={cancelling}
              title={t('stopTitle')} data-testid="sql-cancel">
              {cancelling ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Square className="mr-2 h-4 w-4" />}
              {cancelling ? t('cancelling') : tc('cancel')}
            </Button>
          )}
          <Button onClick={() => execute()} disabled={running || !query.trim()} size="sm" data-tour="project-sql-run">
            {running ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Play className="mr-2 h-4 w-4" />
            )}
            {tc('run', { key: runKey })}
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive">
          <span className="flex-1 whitespace-pre-wrap">{error}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
            onClick={async () => {
              if (!(await copyText(error))) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            title={tc('copyError')}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </Button>
        </div>
      )}

      {result?.notices && result.notices.length > 0 && (
        <div className="rounded-md border border-border bg-muted/40 p-3 text-sm" data-testid="sql-notices">
          <div className="mb-1 text-xs font-medium text-muted-foreground">{t('messages')}</div>
          <ul className="space-y-0.5 font-mono text-xs">
            {result.notices.map((n, i) => (
              <li key={i} className="whitespace-pre-wrap">
                <span className="text-muted-foreground">{n.severity}:</span> {n.message}
                {n.detail ? ` — ${n.detail}` : ''}
                {n.hint ? ` ${t('noticeHint', { hint: n.hint })}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                {result.resultSets && (result.statements ?? result.resultSets).length > 1
                  ? t('statementCount', {
                      count: (result.statements ?? result.resultSets).length,
                      capped: result.capped ? 'yes' : 'no',
                    })
                  : result.paginated && (result.total ?? null) !== null
                    ? tc('totalPage', {
                        total: String(result.total),
                        approximate: result.totalIsApprox ? 'yes' : 'no',
                        page: String(result.page ?? 1),
                      })
                    : t('rowsPage', {
                        count: result.rowCount ?? 0,
                        paginated: result.paginated ? 'yes' : 'no',
                        page: String(result.page ?? 1),
                      })}
              </span>
              <span>{result.duration}ms</span>
              {result.paginated && (
                <div className="flex items-center gap-1">
                  <Button type="button" variant="outline" size="sm" disabled={running || (result.page ?? 1) <= 1} title={t('previousTitle')} onClick={() => goToPage((result.page ?? 1) - 1)}>{tc('prev')}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={running || ((result.rows?.length ?? 0) < (result.limit ?? 100))} title={t('nextTitle')} onClick={() => goToPage((result.page ?? 1) + 1)}>{tc('next')}</Button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={copyResultAsMarkdown}>
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {tc('copyMarkdown')}
              </Button>
              <Button variant="outline" size="sm" onClick={copyResultAsJson}>
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {tc('copyJson')}
              </Button>
              <Button variant="outline" size="sm" onClick={downloadResultAsCsv}>
                <FileDown className="mr-1.5 h-3.5 w-3.5" />
                {tc('downloadCsv')}
              </Button>
              <Button variant="outline" size="sm" onClick={downloadResultAsExcel}>
                <FileDown className="mr-1.5 h-3.5 w-3.5" />
                {tc('downloadExcel')}
              </Button>
            </div>
          </div>

          {result.mode === 'separate' && result.statements ? (
            // Run separately: every statement with its outcome, in order (#325).
            <div className="space-y-4" data-testid="sql-statement-results">
              <div className="text-xs font-medium">{separateRunSummary(result, tSeparate)}</div>
              {(() => {
                // Statements the SQL guard refused were not sent to the database (#24).
                const { items, reasons } = skippedStatements(result);
                if (!items.length) return null;
                return (
                  <div
                    className="space-y-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text"
                    data-testid="sql-skipped-statements"
                  >
                    <div className="font-medium">
                      {t('skipped', { count: items.length })}
                    </div>
                    <ul className="space-y-0.5">
                      {items.map((st) => (
                        <li key={st.index}>
                          {st.line
                            ? t('statementLine', { number: String(st.index), line: String(st.line) })
                            : t('statement', { number: String(st.index) })}
                          <span className="ml-2 font-mono">{st.statement}</span>
                        </li>
                      ))}
                    </ul>
                    {reasons.map((reason) => (
                      <p key={reason} className="whitespace-pre-wrap">{reason}</p>
                    ))}
                  </div>
                );
              })()}
              {(() => {
                let okIdx = 0;
                return result.statements.map((st) => {
                  const rs = st.ok ? result.resultSets?.[okIdx++] : undefined;
                  const outcome = statementOutcome(st);
                  const tone =
                    outcome === 'ok' ? 'text-muted-foreground' : outcome === 'skipped' ? 'text-warning-text' : 'text-destructive';
                  return (
                    <div key={st.index} className="space-y-1">
                      <div className={`text-xs font-medium ${tone}`}>
                        {st.line
                          ? t('statementLine', { number: String(st.index), line: String(st.line) })
                          : t('statement', { number: String(st.index) })}{' '}
                        ·{' '}
                        {outcome === 'ok'
                          ? st.rowCount != null
                            ? t('rows', { count: st.rowCount })
                            : t('executed')
                          : t(`outcome.${outcome}`)}
                        <span className="ml-2 font-mono font-normal">{st.statement}</span>
                      </div>
                      {outcome === 'failed' && <div className="whitespace-pre-wrap text-xs text-destructive">{st.error}</div>}
                      {rs?.fields?.length ? renderResultTable(tc('executed'), rs.fields, rs.rows) : null}
                    </div>
                  );
                });
              })()}
            </div>
          ) : result.resultSets && result.resultSets.length > 1 ? (
            // Multi-statement script: show every statement's output in order.
            <div className="space-y-4">
              {result.resultSets.map((rs, i) => (
                <div key={i} className="space-y-1">
                  <div className="text-xs font-medium text-muted-foreground">
                    {t('statement', { number: String(i + 1) })}
                    {' · '}
                    {rs.fields?.length
                      ? t('resultRows', { count: rs.rows?.length ?? 0, shown: String(rs.rows?.length ?? 0) })
                      : rs.rowCount != null
                        ? t('rowsAffected', { count: rs.rowCount, shown: String(rs.rowCount) })
                        : t('executed')}
                  </div>
                  {renderResultTable(tc('executed'), rs.fields, rs.rows)}
                </div>
              ))}
            </div>
          ) : (
            renderResultTable(tc('executed'), result.fields, result.rows)
          )}
        </div>
      )}
    </div>
  );
}
