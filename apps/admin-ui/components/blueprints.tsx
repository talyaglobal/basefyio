'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { describeRowLimit, isSheetFileName, splitSheet, type SheetCount } from '@/lib/sheet-header';
import { PageHeader } from '@/components/ui/page-header';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type {
  BlueprintSummary,
  BlueprintDetail,
  BlueprintSheet,
  ProjectListItem,
  MigrationRun,
  TextCodes,
} from '@/lib/types';
import {
  addColumn,
  editColumn,
  fromDraft,
  linkOptions,
  removeColumn,
  renameTable,
  setPrimaryKey,
  toDraft,
  type BlueprintDraft,
} from '@/lib/blueprint-draft';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import {
  FileSpreadsheet,
  Upload,
  Loader2,
  Trash2,
  CheckCircle2,
  ArrowLeft,
  Table2,
  Database,
  Download,
  Pencil,
  Plus,
} from 'lucide-react';
import { formatDate } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { latestRequest } from '@/lib/latest-request';
import { FormSelect } from '@/components/ui/form-select';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const MAX_SAMPLE_ROWS = 200;
const COLUMN_TYPES = ['text', 'integer', 'bigint', 'numeric', 'boolean', 'date', 'timestamptz', 'uuid', 'jsonb'];

/** A small starter workbook: one sheet per table, header row + example rows. */
function downloadTemplate() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['name', 'email', 'phone', 'created_at'],
      ['Ada Lovelace', 'ada@example.com', '+44 20 7946 0000', '2026-01-15'],
      ['Alan Turing', 'alan@example.com', '+44 20 7946 0001', '2026-02-03'],
    ]),
    'customers',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['order_number', 'customer_email', 'total', 'status', 'ordered_at'],
      ['A-1001', 'ada@example.com', 120.5, 'paid', '2026-02-10'],
      ['A-1002', 'alan@example.com', 80, 'pending', '2026-02-11'],
    ]),
    'orders',
  );
  XLSX.writeFile(wb, 'basefyio-starter-template.xlsx');
}

/**
 * CSV bytes are decoded here: SheetJS reads a byte array as Latin-1, which turns
 * UTF-8 Turkish text into mojibake. A BOM decides; otherwise strictly valid UTF-8
 * wins and anything else is Windows-1254 (what Turkish Excel saves).
 */
function decodeCsv(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1254').decode(buf);
  }
}

/** An Excel date cell as text in the user's own calendar (no UTC shift): date only at midnight. */
function dateCell(v: unknown): unknown {
  if (!(v instanceof Date)) return v;
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  return v.getHours() || v.getMinutes() || v.getSeconds() ? `${day} ${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}` : day;
}

/** Rows sent for a data import ("Import the rows too"); the analysis needs only a sample. */
const MAX_IMPORT_ROWS = 20_000;

async function parseSheets(file: File, maxRows = MAX_SAMPLE_ROWS): Promise<{ sheets: BlueprintSheet[]; counts: SheetCount[] }> {
  const buf = await file.arrayBuffer();
  const isCsv = /\.csv$/i.test(file.name);
  // raw: keep CSV cells as text ("12,50", "01.02.2026"); the server reads them in the file's locale.
  const wb = isCsv
    ? XLSX.read(decodeCsv(buf), { type: 'string', raw: true })
    : XLSX.read(buf, { type: 'array', cellDates: true });
  const sheets: BlueprintSheet[] = [];
  const counts: SheetCount[] = [];
  for (const sheetName of wb.SheetNames) {
    // A CSV has one anonymous sheet: the table takes the file's name.
    const name = isCsv ? file.name.replace(/\.csv$/i, '') : sheetName;
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false });
    if (rows.length < 2) continue;
    // The header is the first well-filled row, not a title line above the table (#323).
    const split = splitSheet(rows as unknown[][], maxRows);
    if (split.rows.length === 0) continue;
    const dataRows = split.rows.map((r) => r.map(dateCell));
    sheets.push({ name, headers: split.headers, rows: dataRows, ...(split.total > dataRows.length ? { totalRows: split.total } : {}) });
    counts.push({ name, total: split.total, kept: dataRows.length });
  }
  return { sheets, counts };
}

const DOMAINS = ['crm', 'inventory', 'orders', 'hr'] as const;
const SAFETIES = ['safe', 'review', 'destructive'] as const;
const STATUSES = ['DRAFT', 'APPROVED', 'GENERATING', 'GENERATED', 'FAILED'] as const;
type BlueprintTranslator = Translator<'blueprints'>;

// A value only a newer API knows is shown as it is sent.
function statusText(status: string, t: BlueprintTranslator): string {
  const known = STATUSES.find((s) => s === status);
  return known ? t(`status.${known}`) : status;
}

function safetyText(safety: string, t: BlueprintTranslator): string {
  const known = SAFETIES.find((s) => s === safety);
  return known ? t(`safety.${known}`) : safety;
}

function domainText(domain: string | null, t: BlueprintTranslator): string {
  if (!domain || domain === 'generic') return t('genericDomain');
  const known = DOMAINS.find((d) => d === domain);
  return known ? t(`domain.${known}`) : domain;
}

function safetyColor(safety: string) {
  switch (safety) {
    case 'destructive':
      return 'text-danger-text';
    case 'review':
      return 'text-warning-text';
    default:
      return 'text-success-text';
  }
}

function statusVariant(status: string) {
  switch (status) {
    case 'GENERATED':
      return 'bg-success/15 text-success-text';
    case 'APPROVED':
      return 'bg-info-subtle text-info-text';
    case 'GENERATING':
      return 'bg-warning/15 text-warning-text';
    case 'FAILED':
      return 'bg-danger/15 text-danger-text';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

export function Blueprints({ teamId }: { teamId: string | null }) {
  const t = useTranslations('blueprints');
  const tErrors = useTranslations('errors');
  // Read through a ref: a new language must not load the list again.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [list, setList] = useState<BlueprintSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const [pending, setPending] = useState<{ file: File; name: string } | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // The list belongs to one organization: a late answer of the previous one is dropped.
  const loads = useRef(latestRequest());
  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(async () => {
    const newest = loads.current.next();
    setList([]);
    setLoadFailed(false);
    if (!teamId) return;
    setLoading(true);
    try {
      const found = await api.blueprints.list(teamId);
      if (newest()) setList(found);
    } catch (e: any) {
      if (!newest()) return;
      setLoadFailed(true);
      toast.error(errorText(e, text.current.tErrors, { fallback: text.current.t('toast.listFailed') }));
    } finally {
      if (newest()) setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    load();
  }, [load]);

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isSheetFileName(file.name)) {
      toast.error(t('file.wrongType'));
      return;
    }
    setPending({ file, name: file.name.replace(/\.(xlsx|xls|csv)$/i, '') });
  };

  const analyze = async () => {
    if (!pending || !teamId) return;
    setAnalyzing(true);
    try {
      const { sheets, counts } = await parseSheets(pending.file);
      if (sheets.length === 0) {
        toast.error(t('file.noSheetsHint'));
        return;
      }
      const bp = await api.blueprints.analyze({ teamId, name: pending.name.trim() || t('list.untitled'), sheets });
      const totalRows = counts.reduce((n, c) => n + c.total, 0);
      toast.success(t('toast.analyzed', { sheets: sheets.length, rows: totalRows }));
      const limit = describeRowLimit(counts.map((c) => ({ ...c, kept: Math.min(c.total, MAX_IMPORT_ROWS) })), MAX_IMPORT_ROWS, t);
      if (limit) toast.warning(limit, { duration: 15000 });
      setPending(null);
      router.push(`/dashboard/blueprints/${bp.id}`);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.analyzeFailed') }));
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="space-y-6">
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        className="hidden"
        onChange={onFile}
      />
      <PageHeader
        icon={<FileSpreadsheet />}
        title={t('title')}
        description={t('list.description')}
        actions={
          <>
            <Button variant="outline" onClick={downloadTemplate} data-tour="blueprints-template">
              <Download className="mr-1 h-4 w-4" /> {t('list.template')}
            </Button>
            <Button onClick={() => fileRef.current?.click()} disabled={analyzing || !teamId} data-tour="blueprints-new">
              <Upload className="mr-1 h-4 w-4" />
              {t('list.new')}
            </Button>
          </>
        }
      />

      {pending && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
          <FileSpreadsheet className="h-4 w-4 text-muted-foreground" />
          <span className="max-w-[14rem] truncate text-sm text-muted-foreground">{pending.file.name}</span>
          <Input
            aria-label={t('list.name')}
            className="w-64"
            value={pending.name}
            onChange={(e) => setPending({ ...pending, name: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && analyze()}
          />
          <Button onClick={analyze} disabled={analyzing}>
            {analyzing && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {t('list.analyze')}
          </Button>
          <Button variant="ghost" onClick={() => setPending(null)} disabled={analyzing}>
            {t('cancel')}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : loadFailed ? (
        <div role="alert" className="space-y-3 rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p>{t('list.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>
        </div>
      ) : list.length === 0 ? (
        <div data-tour="blueprints-list" className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          {t('list.empty')}
        </div>
      ) : (
        <div className="space-y-2">
          {list.map((bp, bpIndex) => (
            <button
              key={bp.id}
              data-tour={bpIndex === 0 ? 'blueprints-list' : undefined}
              onClick={() => router.push(`/dashboard/blueprints/${bp.id}`)}
              className="flex w-full items-center gap-3 rounded-lg border bg-card p-4 text-left hover:bg-accent"
            >
              <Database className="h-4 w-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{bp.name}</div>
                <div className="text-xs text-muted-foreground">
                  {domainText(bp.domain, t)} · {formatDate(bp.createdAt)}
                </div>
              </div>
              <span className={`rounded px-2 py-0.5 text-xs font-medium ${statusVariant(bp.status)}`}>
                {statusText(bp.status, t)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function BlueprintDetailView({
  id,
  teamId,
  onBack,
}: {
  id: string;
  teamId: string | null;
  onBack: () => void;
}) {
  const t = useTranslations('blueprints');
  const tErrors = useTranslations('errors');
  // Read through a ref: a new language must not load the blueprint again.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [bp, setBp] = useState<BlueprintDetail | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [targetProject, setTargetProject] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<MigrationRun | null>(null);
  const resyncRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<BlueprintDraft | null>(null);
  const [importData, setImportData] = useState(false);
  const [dataSheets, setDataSheets] = useState<BlueprintSheet[] | null>(null);
  const [dataCounts, setDataCounts] = useState<SheetCount[]>([]);
  const rowLimitNote = describeRowLimit(dataCounts, MAX_IMPORT_ROWS, t);
  const [notes, setNotes] = useState<string[]>([]);
  const [noteCodes, setNoteCodes] = useState<TextCodes>();
  const serverTexts = useServerTexts();
  const dataRef = useRef<HTMLInputElement>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const detail = await api.blueprints.get(id);
      setBp(detail);
      setTargetProject((prev) => prev || detail.projectId || '');
    } catch (e: any) {
      setLoadFailed(true);
      toast.error(errorText(e, text.current.tErrors, { fallback: text.current.t('toast.loadFailed') }));
    }
  }, [id]);

  useEffect(() => {
    load();
    if (teamId) api.projects.list(teamId, { sizes: false }).then(setProjects).catch(() => {});
  }, [load, teamId]);

  const onResync = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isSheetFileName(file.name)) {
      toast.error(t('file.wrongType'));
      return;
    }
    setBusy(true);
    try {
      const { sheets } = await parseSheets(file);
      if (sheets.length === 0) {
        toast.error(t('file.noSheets'));
        return;
      }
      await api.blueprints.resync(id, sheets);
      setPlan(null);
      toast.success(t('toast.synced'));
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.syncFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const onDataFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isSheetFileName(file.name)) {
      toast.error(t('file.wrongType'));
      return;
    }
    try {
      // Every row (up to MAX_IMPORT_ROWS), not the sample the analysis used (#323).
      const { sheets, counts } = await parseSheets(file, MAX_IMPORT_ROWS);
      if (sheets.length === 0) toast.error(t('file.noSheets'));
      else {
        setDataSheets(sheets);
        const limit = describeRowLimit(counts, MAX_IMPORT_ROWS, t);
        setDataCounts(counts);
        if (limit) toast.warning(limit, { duration: 15000 });
      }
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('toast.readFailed') }));
    }
  };

  const planMigration = async () => {
    setBusy(true);
    try {
      const run = await api.migrations.plan(id);
      setPlan(run);
      if (run.plan.changes.length === 0) toast.info(t('toast.noChanges'));
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.planFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const applyMigration = async () => {
    if (!plan) return;
    const destructive = plan.plan.hasDestructive;
    if (destructive) {
      const ok = await confirmDialog({
        title: t('applyDialog.title'),
        description: t('applyDialog.text'),
        confirmText: t('applyDialog.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await api.migrations.apply(plan.id, destructive);
      toast.success(t('toast.applied', { count: res.appliedCount }));
      setPlan(null);
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.applyFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const edit = (change: (d: BlueprintDraft) => BlueprintDraft) => setDraft((d) => d && change(d));

  const saveDraft = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      await api.blueprints.update(id, { dataModel: fromDraft(draft) });
      setDraft(null);
      setPlan(null);
      toast.success(t('toast.saved'));
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.saveFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!bp?.applicationModel) return;
    setBusy(true);
    try {
      await api.blueprints.approve(bp.id, bp.applicationModel);
      toast.success(t('toast.approved'));
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.approveFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    if (!targetProject) {
      toast.error(t('toast.chooseProject'));
      return;
    }
    const ok = await confirmDialog({
      title: t('generateDialog.title'),
      description: t(importData ? 'generateDialog.textWithRows' : 'generateDialog.text', {
        count: bp?.dataModel.tables.length ?? 0,
        project: projects.find((p) => p.id === targetProject)?.name ?? t('generateDialog.selectedProject'),
      }),
      confirmText: t('generateDialog.confirm'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api.blueprints.generate(bp!.id, targetProject, importData ? (dataSheets ?? undefined) : undefined);
      const rowCount = Object.values(res.rows ?? {}).reduce((n, c) => n + c, 0);
      toast.success(
        importData
          ? t('toast.generatedWithRows', { created: res.created, skipped: res.skipped, rows: rowCount })
          : t('toast.generated', { created: res.created, skipped: res.skipped }),
      );
      if (importData && rowCount === 0) {
        toast.warning(t('toast.noRows'));
      }
      if (res.pendingChanges) {
        toast.info(t('toast.pendingChanges'));
      }
      setNoteCodes(res.textCodes);
      setNotes([...(res.notes ?? []), ...(importData && rowLimitNote ? [rowLimitNote] : [])]);
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.generateFailed') }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: t('deleteDialog.title'),
      description: t('deleteDialog.text'),
      confirmText: t('deleteDialog.confirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.blueprints.remove(id);
      toast.success(t('toast.deleted'));
      onBack();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: t('toast.deleteFailed') }));
    }
  };

  if (!bp && loadFailed) {
    return (
      <div role="alert" className="space-y-3 p-6 text-sm text-muted-foreground">
        <p>{t('detail.loadFailed')}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>
          <Button size="sm" variant="ghost" onClick={onBack}>{t('detail.back')}</Button>
        </div>
      </div>
    );
  }

  if (!bp) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <input
        ref={resyncRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        className="hidden"
        onChange={onResync}
      />
      <PageHeader
        breadcrumb={[{ label: t('title'), href: '/dashboard/blueprints' }, { label: bp.name }]}
        title={bp.name}
        description={
          <span className="flex items-center gap-2">
            <span className={`rounded px-2 py-0.5 text-xs font-medium ${statusVariant(bp.status)}`}>
              {statusText(bp.status, t)}
            </span>
            <span>{domainText(bp.domain, t)}</span>
          </span>
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => resyncRef.current?.click()} disabled={busy || !!draft} title={draft ? t('detail.editsFirst') : undefined} data-tour="blueprint-detail-sync">
              <Upload className="mr-1 h-3.5 w-3.5" /> {t('detail.sync')}
            </Button>
            <Button aria-label={t('detail.delete')} variant="ghost" size="sm" onClick={remove}>
              <Trash2 className="h-4 w-4 text-danger-text" />
            </Button>
          </>
        }
      />

      {/* Tables */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">
            {t('detail.dataModel', { count: bp.dataModel.tables.length })}
          </h2>
          {draft ? (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)} disabled={busy}>
                {t('cancel')}
              </Button>
              <Button size="sm" onClick={saveDraft} disabled={busy}>
                {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                {t('detail.save')}
              </Button>
            </div>
          ) : (
            bp.status !== 'GENERATING' && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDraft(toDraft(bp.dataModel))}
                disabled={busy}
                data-tour="blueprint-detail-edit"
              >
                <Pencil className="mr-1 h-3.5 w-3.5" /> {t('detail.edit')}
              </Button>
            )
          )}
        </div>
        {!draft && bp.dataModel.warnings && bp.dataModel.warnings.length > 0 && (
          <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning-text">
            {bp.dataModel.warnings.map((w, i) => (
              <div key={i}>{serverTexts.line(w, bp.textCodes)}</div>
            ))}
          </div>
        )}
        {!draft && bp.dataModel.relations && bp.dataModel.relations.length > 0 && (
          <div className="rounded-lg border bg-card p-3 text-xs text-muted-foreground">
            {t('detail.links', {
              links: bp.dataModel.relations.map((r) => `${r.fromTable}.${r.fromColumn} → ${r.toTable}.${r.toColumn}`).join(', '),
            })}
          </div>
        )}
        {draft
          ? draft.tables.map((table, ti) => (
              <div key={table.key} className="space-y-2 rounded-lg border bg-card p-4" data-tour={ti === 0 ? 'blueprint-detail-table' : undefined}>
                <div className="flex flex-wrap items-center gap-2">
                  <Table2 className="h-4 w-4 text-primary" />
                  <Input
                    aria-label={t('editor.tableName')}
                    value={table.name}
                    className="h-8 max-w-xs font-medium"
                    onChange={(e) => edit((d) => renameTable(d, table.key, e.target.value))}
                  />
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {t('editor.primaryKey')}
                    <FormSelect
                      aria-label={t('editor.primaryKeyOf', { table: table.name })}
                      value={table.primaryKey}
                      className="h-8"
                      onChange={(e) => edit((d) => setPrimaryKey(d, table.key, e.target.value))}
                    >
                      <option value="">{t('editor.generatedKey')}</option>
                      {table.columns
                        .filter((c) => c.type !== 'jsonb' || c.key === table.primaryKey)
                        .map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.name}
                          </option>
                        ))}
                    </FormSelect>
                  </label>
                </div>
                {table.columns.map((c) => (
                  <div key={c.key} className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label={t('editor.columnName')}
                      value={c.name}
                      className="h-8 w-48"
                      onChange={(e) => edit((d) => editColumn(d, table.key, c.key, { name: e.target.value }))}
                    />
                    <FormSelect
                      aria-label={t('editor.columnType')}
                      value={c.type}
                      className="h-8"
                      onChange={(e) => edit((d) => editColumn(d, table.key, c.key, { type: e.target.value }))}
                    >
                      {COLUMN_TYPES.map((ty) => (
                        <option key={ty} value={ty}>
                          {ty}
                        </option>
                      ))}
                    </FormSelect>
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={c.nullable}
                        disabled={c.key === table.primaryKey}
                        onChange={(e) => edit((d) => editColumn(d, table.key, c.key, { nullable: e.target.checked }))}
                      />
                      {t('editor.nullable')}
                    </label>
                    <FormSelect
                      aria-label={t('editor.linkOf', { column: `${table.name}.${c.name}` })}
                      value={c.link ?? ''}
                      className="h-8 max-w-56"
                      onChange={(e) => edit((d) => editColumn(d, table.key, c.key, { link: e.target.value || undefined }))}
                    >
                      <option value="">{t('editor.noLink')}</option>
                      {linkOptions(draft, c, t).map((o) => (
                        <option key={o.value} value={o.value}>
                          {`→ ${o.label}`}
                        </option>
                      ))}
                    </FormSelect>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t('editor.removeColumnNamed', { column: c.name })}
                      title={table.columns.length === 1 ? t('editor.lastColumn') : t('editor.removeColumn')}
                      disabled={table.columns.length === 1}
                      onClick={() => edit((d) => removeColumn(d, table.key, c.key))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                    {c.sampleValues[0] && (
                      <span className="text-xs text-muted-foreground">
                        {t('editor.example', { values: c.sampleValues.slice(0, 2).join(', ') })}
                      </span>
                    )}
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => edit((d) => addColumn(d, table.key))}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> {t('editor.addColumn')}
                </Button>
              </div>
            ))
          : bp.dataModel.tables.map((table, ti) => (
              <div key={table.name} className="rounded-lg border bg-card p-4" data-tour={ti === 0 ? 'blueprint-detail-table' : undefined}>
                <div className="mb-2 flex items-center gap-2 font-medium">
                  <Table2 className="h-4 w-4 text-primary" /> {table.name}
                  {table.label !== table.name && (
                    <span className="text-xs text-muted-foreground">({table.label})</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {!table.primaryKey && (
                    <Badge variant="secondary" className="text-xs font-normal">
                      {t('column.generatedId')}
                    </Badge>
                  )}
                  {table.columns.map((c) => (
                    <Badge key={c.name} variant="secondary" className="text-xs font-normal">
                      {c.name === table.primaryKey
                        ? t('column.primaryKey', { name: c.name, type: c.type })
                        : c.nullable
                          ? `${c.name}: ${c.type}`
                          : t('column.required', { name: c.name, type: c.type })}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
        {bp.status === 'DRAFT' && (
          <Button onClick={approve} disabled={busy || !!draft} data-tour="blueprint-detail-approve">
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            <CheckCircle2 className="mr-1 h-4 w-4" /> {t('generate.approve')}
          </Button>
        )}
        {(bp.status === 'APPROVED' || bp.status === 'GENERATED' || bp.status === 'FAILED') && (
          <>
            <span data-tour="blueprint-detail-target">
              <Combobox
                className="w-64"
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
                value={targetProject}
                onValueChange={setTargetProject}
                placeholder={t('generate.selectProject')}
                searchPlaceholder={t('generate.searchProjects')}
              />
            </span>
            <Button onClick={generate} disabled={busy || !!draft || !targetProject || (importData && !dataSheets)} title={draft ? t('detail.editsFirst') : undefined} data-tour="blueprint-detail-generate">
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              <Database className="mr-1 h-4 w-4" />
              {bp.generatedDataModel ? t('generate.again') : t('generate.first')}
            </Button>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={importData} onChange={(e) => setImportData(e.target.checked)} />
              {t('generate.withRows')}
            </label>
            {importData && !dataSheets && (
              <span className="text-xs text-muted-foreground">
                {t('generate.chooseAgain')}
              </span>
            )}
            {importData && rowLimitNote && (
              <span className="text-xs text-warning-text">{rowLimitNote}</span>
            )}
            {importData && (
              <>
                <input ref={dataRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={onDataFile} />
                <Button variant="outline" size="sm" onClick={() => dataRef.current?.click()} disabled={busy}>
                  <Upload className="mr-1 h-3.5 w-3.5" /> {dataSheets ? t('generate.sheetsReady', { count: dataSheets.length }) : t('generate.chooseFile')}
                </Button>
              </>
            )}
          </>
        )}
      </div>

      {notes.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning-text">
          {notes.map((n, i) => (
            <div key={i}>{serverTexts.line(n, noteCodes)}</div>
          ))}
        </div>
      )}

      {/* Migrations — available once tables exist, also after "Sync from Excel" set the status back to APPROVED */}
      {(bp.status === 'GENERATED' || (bp.status === 'APPROVED' && bp.generatedDataModel)) && (
        <div className="space-y-3 rounded-lg border bg-card p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">{t('migrations.title')}</h2>
            <Button size="sm" variant="outline" onClick={planMigration} disabled={busy || !!draft} data-tour="blueprint-detail-plan">
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {t('migrations.plan')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('migrations.intro')}
          </p>

          {plan && (
            <div className="space-y-2">
              {plan.plan.changes.length === 0 ? (
                <div className="text-sm text-muted-foreground">
                  {t('migrations.none')}
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    {plan.plan.changes.map((c, i) => (
                      <div key={i} className="flex items-center gap-2 text-sm">
                        <span className={`shrink-0 text-xs font-medium ${safetyColor(c.safety)}`}>
                          {safetyText(c.safety, t)}
                        </span>
                        <span>{serverTexts.text(c.detail, c.detailCode)}</span>
                      </div>
                    ))}
                  </div>
                  <Button onClick={applyMigration} disabled={busy} size="sm">
                    {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                    {t('migrations.apply')}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
