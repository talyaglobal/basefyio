'use client';

/**
 * Database management — Schemas / Columns / Enums (read-only), Indexes / Triggers /
 * Database functions / Extensions / Policies / Roles for the project database. Postgres functions created here are
 * instantly callable as APIs via POST /rest/v1/rpc/{name}.
 */

import { useLiveArea } from '@/lib/use-live-refresh';
import { PageHeader } from '@/components/ui/page-header';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Loader2, Plus, Trash2, RefreshCw } from 'lucide-react';
import { RlsPolicyEditor } from '@/components/rls-policy-editor';
import { DatabaseRolesPanel } from '@/components/database-roles-panel';
import { ReadOnlyListing } from '@/components/database-read-only-listing';
import { filterDbRows } from '@/lib/db-listing';
import { latestRequest } from '@/lib/latest-request';
import { isNetworkError, NETWORK_ERROR_MESSAGE } from '@/lib/network-error';
import { FormSelect } from '@/components/ui/form-select';

type Tab = 'schemas' | 'columns' | 'enums' | 'indexes' | 'triggers' | 'functions' | 'extensions' | 'policies' | 'roles';

/** Tabs that only list what is there (#41): no create button. */
const READ_ONLY_TABS: Tab[] = ['schemas', 'columns', 'enums'];

/** The tabs whose list this page loads and draws itself. */
type ListTab = Exclude<Tab, 'policies' | 'roles'>;

const FN_TEMPLATE = `CREATE OR REPLACE FUNCTION hello(name text)
RETURNS text
LANGUAGE sql
AS $$
  SELECT 'Hello, ' || name;
$$;`;

function DatabasePageInner() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('database');
  const tErrors = useTranslations('errors');
  // The table editor links straight to the project's policies.
  const search = useSearchParams();
  const wanted = search.get('tab');
  const focusTable = search.get('table');
  const [tab, setTab] = useState<Tab>(wanted === 'policies' ? 'policies' : 'indexes');
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<any[]>([]);
  const [tables, setTables] = useState<string[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Create-index form
  const [ixTable, setIxTable] = useState('');
  const [ixColumns, setIxColumns] = useState('');
  const [ixUnique, setIxUnique] = useState(false);
  const [ixMethod, setIxMethod] = useState('btree');
  const [ixName, setIxName] = useState('');
  // Create-trigger form
  const [trName, setTrName] = useState('');
  const [trTable, setTrTable] = useState('');
  const [trTiming, setTrTiming] = useState<'BEFORE' | 'AFTER'>('AFTER');
  const [trEvents, setTrEvents] = useState<string[]>(['INSERT']);
  const [trFn, setTrFn] = useState('');
  const [trForEach, setTrForEach] = useState<'ROW' | 'STATEMENT'>('ROW');
  const [triggerFns, setTriggerFns] = useState<string[]>([]);
  // Create-function form
  const [fnSql, setFnSql] = useState(FN_TEMPLATE);
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  // Columns tab: the server stops at 5000 columns and says so; the filter narrows the list.
  const [columnsPartial, setColumnsPartial] = useState(false);
  const [filter, setFilter] = useState('');

  const tabRef = useRef(tab);
  tabRef.current = tab;
  const requests = useRef(latestRequest()).current;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  const load = useCallback(async (next: Tab, silent = false) => {
    // Another tab was opened while an action of this one was running: its list is loaded already.
    if (next !== tabRef.current) return;
    // An answer that arrives after the next tab was opened must not fill that tab with these rows.
    const newest = requests.next();
    // A background refresh keeps what is on screen; while the first load still runs there is nothing to keep.
    const quiet = silent && !loadingRef.current;
    if (next === 'policies' || next === 'roles') {
      // The policy editor and the roles panel load their own data.
      setRows([]);
      setLoading(false);
      return;
    }
    if (!quiet) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      if (next === 'columns') {
        const r = await api.projects.dbColumns(id);
        if (!newest()) return;
        setRows(r.columns);
        setColumnsPartial(r.partial);
        setLoadError(null);
        return;
      }
      const data =
        next === 'schemas' ? await api.projects.dbSchemas(id)
        : next === 'enums' ? await api.projects.dbEnums(id)
        : next === 'indexes' ? await api.projects.dbIndexes(id)
        : next === 'triggers' ? await api.projects.dbTriggers(id)
        : next === 'functions' ? await api.projects.dbFunctions(id)
        : await api.projects.dbExtensions(id);
      if (!newest()) return;
      setRows(data as any[]);
      setLoadError(null);
    } catch (err: any) {
      // A failed background refresh keeps the rows that are on screen.
      if (!newest() || quiet) return;
      // A failed load is not an empty list: say so, and offer a retry instead of "No extensions yet".
      setLoadError({ error: err });
      setRows([]);
    } finally {
      if (newest()) setLoading(false);
    }
  }, [id, requests]);

  // Re-read the table list whenever a create dialog opens, so a table made since the page loaded is offered (#591).
  const loadTables = useCallback(() => {
    api.projects.tables(id).then((list) => setTables(list.map((x: any) => x.name))).catch(() => {});
  }, [id]);
  useEffect(() => { loadTables(); }, [loadTables, dialogOpen]);
  useEffect(() => { setFilter(''); void load(tab); }, [tab, load]);
  useLiveArea({ project: id }, ['database'], () => { loadTables(); return load(tab, true); });
  // Retry by itself when the connection comes back.
  useEffect(() => {
    if (!loadError) return;
    const retry = () => void load(tab);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [loadError, tab, load]);

  // Offer the project's trigger functions in the create-trigger dialog instead of a free-text name.
  useEffect(() => {
    if (!dialogOpen || tab !== 'triggers') return;
    api.projects.dbFunctions(id)
      .then((fns) => setTriggerFns(fns.filter((f: any) => f.returns === 'trigger').map((f: any) => f.name as string)))
      .catch(() => setTriggerFns([]));
  }, [dialogOpen, tab, id]);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      toast.success(success);
      setDialogOpen(false);
      await load(tab);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setBusy(false);
    }
  }

  async function installDefaultExtensions() {
    const ok = await confirmDialog({
      title: t('installRecommended'),
      description: t('install.confirm'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.projects.dbInstallDefaultExtensions(id);
      if (r.error) {
        toast.error(r.error);
      } else {
        const names = r.installed.join(', ');
        const skipped = r.skipped.length;
        toast.success(
          names
            ? skipped ? t('install.doneSkipped', { names, skipped }) : t('install.done', { names })
            : skipped ? t('install.doneNothingSkipped', { skipped }) : t('install.doneNothing'),
        );
      }
      await load(tab);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setBusy(false);
    }
  }

  // The bar scrolls on a phone and in long languages; an opened link must not leave its own tab out of sight.
  const tabBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabBar.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tab]);

  const tabBtn = ({ value, tourAnchor }: { value: Tab; tourAnchor: string }) => (
    <button
      key={value}
      type="button"
      data-tour={tourAnchor}
      data-active={tab === value || undefined}
      onClick={() => {
        if (value === tab) return;
        // Drop the previous tab's rows in the same render, so a tab never draws another tab's rows.
        setRows([]);
        setLoading(true);
        setTab(value);
      }}
      className={`whitespace-nowrap shrink-0 rounded px-3 py-1.5 text-sm ${tab === value ? 'bg-background font-medium' : 'text-muted-foreground hover:text-foreground'}`}
    >
      {t(`tabs.${value}`)}
    </button>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        actions={
        <>
          {tab !== 'policies' && tab !== 'roles' && (
            <Button aria-label={t('refresh')} variant="outline" size="icon" className="h-8 w-8 shrink-0" onClick={() => { loadTables(); void load(tab); }}>
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          )}
          {tab === 'extensions' && (
            <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={installDefaultExtensions} disabled={busy}>
              {t('installRecommended')}
            </Button>
          )}
          {tab !== 'extensions' && tab !== 'policies' && tab !== 'roles' && !READ_ONLY_TABS.includes(tab) && (
            <Button size="sm" className="whitespace-nowrap" onClick={() => setDialogOpen(true)} data-tour="project-database-new">
              <Plus className="mr-1.5 h-4 w-4 shrink-0" />
              {t(`new.${tab as 'indexes' | 'triggers' | 'functions'}`)}
            </Button>
          )}
        </>
        }
      />

      <div ref={tabBar} className="inline-flex max-w-full overflow-x-auto rounded-lg border bg-muted/40 p-1">
        {tabBtn({ value: 'schemas', tourAnchor: 'project-database-tab-schemas' })}
        {tabBtn({ value: 'columns', tourAnchor: 'project-database-tab-columns' })}
        {tabBtn({ value: 'enums', tourAnchor: 'project-database-tab-enums' })}
        {tabBtn({ value: 'indexes', tourAnchor: 'project-database-tab-indexes' })}
        {tabBtn({ value: 'triggers', tourAnchor: 'project-database-tab-triggers' })}
        {tabBtn({ value: 'functions', tourAnchor: 'project-database-tab-functions' })}
        {tabBtn({ value: 'extensions', tourAnchor: 'project-database-tab-extensions' })}
        {tabBtn({ value: 'policies', tourAnchor: 'project-database-tab-policies' })}
        {tabBtn({ value: 'roles', tourAnchor: 'project-database-tab-roles' })}
      </div>

      {tab === 'functions' && (
        <p className="text-sm text-muted-foreground">
          {t.rich('functionsIntro', {
            endpoint: `POST ${(process.env.NEXT_PUBLIC_API_URL || 'https://api.basefyio.com').replace(/\/+$/, '')}/api/rest/v1/rpc/{name}`,
            call: "bf.rpc('name', args)",
            code: (chunks) => <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{chunks}</code>,
          })}
        </p>
      )}

      {(tab === 'columns' || tab === 'enums' || tab === 'schemas') && !loading && !loadError && rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} className="h-8 max-w-xs"
            placeholder={tab === 'columns' ? t('filter.columns') : t('filter.name')} aria-label={t(`filterAria.${tab}`)} />
          {tab === 'columns' && columnsPartial && (
            <span className="text-xs text-muted-foreground">{t('columnsPartial')}</span>
          )}
        </div>
      )}

      {tab === 'policies' ? (
        <RlsPolicyEditor projectId={id} focusTable={focusTable} />
      ) : tab === 'roles' ? (
        <DatabaseRolesPanel projectId={id} />
      ) : loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : loadError ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-6 text-center text-sm">
          <p className="text-destructive">
            {t(`loadFailed.${tab as ListTab}`, {
              reason: errorText(isNetworkError(loadError.error) ? new Error(NETWORK_ERROR_MESSAGE) : loadError.error, tErrors, { fallback: t('listFailed') }),
            })}
          </p>
          <Button size="sm" variant="outline" onClick={() => void load(tab)}>{t('tryAgain')}</Button>
        </div>
      ) : READ_ONLY_TABS.includes(tab) && rows.length > 0 ? (
        <ReadOnlyListing tab={tab as 'schemas' | 'columns' | 'enums'} rows={filterDbRows(tab as 'schemas' | 'columns' | 'enums', rows, filter)} />
      ) : rows.length === 0 ? (
        <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          {t(`empty.${tab as ListTab}`)}
        </div>
      ) : (
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                {tab === 'indexes' && <><th className="whitespace-nowrap px-3 py-2">{t('columns.name')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.table')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.size')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.definition')}</th><th className="sticky right-0 w-12 bg-muted"><span className="sr-only">{t('columns.actions')}</span></th></>}
                {tab === 'triggers' && <><th className="whitespace-nowrap px-3 py-2">{t('columns.name')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.table')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.enabled')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.definition')}</th><th className="w-12"><span className="sr-only">{t('columns.actions')}</span></th></>}
                {tab === 'functions' && <><th className="whitespace-nowrap px-3 py-2">{t('columns.name')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.args')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.returns')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.language')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.security')}</th><th className="w-12"><span className="sr-only">{t('columns.actions')}</span></th></>}
                {tab === 'extensions' && <><th className="whitespace-nowrap px-3 py-2">{t('columns.name')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.version')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.description')}</th><th className="whitespace-nowrap px-3 py-2">{t('columns.enabled')}</th></>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-b last:border-0 align-top">
                  {tab === 'indexes' && (
                    <>
                      <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.table}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs">{r.size}</td>
                      <td className="max-w-[320px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={r.definition}>{r.definition}</td>
                      <td className="sticky right-0 bg-card px-2 py-2">
                        {!r.isPrimary && (
                          <Button aria-label={t('index.dropAria', { name: r.name })} variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                            onClick={async () => {
                              if (!(await confirmDialog({ title: t('index.dropTitle'), description: t('index.dropConfirm', { name: r.name }), destructive: true }))) return;
                              void run(() => api.projects.dbDropIndex(id, r.name), t('index.dropped'));
                            }}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </td>
                    </>
                  )}
                  {tab === 'triggers' && (
                    <>
                      <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.table}</td>
                      <td className="px-3 py-2">
                        <button aria-label={t('trigger.enabledAria', { name: r.name })} type="button" role="switch" aria-checked={r.enabled} disabled={busy}
                          onClick={() => void run(() => api.projects.dbToggleTrigger(id, { name: r.name, table: r.table, enabled: !r.enabled }), r.enabled ? t('trigger.disabledToast') : t('trigger.enabledToast'))}
                          className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${r.enabled ? 'bg-primary' : 'bg-muted-foreground/30'}`}>
                          <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-background transition-transform ${r.enabled ? 'translate-x-4' : 'translate-x-0'}`} />
                        </button>
                      </td>
                      <td className="max-w-[420px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={r.definition}>{r.definition}</td>
                      <td className="px-2 py-2">
                        <Button aria-label={t('trigger.dropAria', { name: r.name })} variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          onClick={async () => {
                            if (!(await confirmDialog({ title: t('trigger.dropTitle'), description: t('trigger.dropConfirm', { name: r.name, table: r.table }), destructive: true }))) return;
                            void run(() => api.projects.dbDropTrigger(id, r.table, r.name), t('trigger.dropped'));
                          }}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </>
                  )}
                  {tab === 'functions' && (
                    <>
                      <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.args || '—'}</td>
                      <td className="px-3 py-2 font-mono text-xs">{r.returns}</td>
                      <td className="px-3 py-2 text-xs">{r.language}</td>
                      <td className="px-3 py-2 text-xs">
                        {r.security === 'DEFINER' ? (
                          <span
                            className="rounded bg-warning/15 px-1.5 py-0.5 font-medium text-warning-text"
                            title={t('definerTitle')}
                          >
                            SECURITY DEFINER{/* i18n-lint-disable-line -- SQL */}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t('invoker')}</span>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <Button aria-label={t('function.dropAria', { name: r.name })} variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          onClick={async () => {
                            if (!(await confirmDialog({ title: t('function.dropTitle'), description: t('function.dropConfirm', { signature: `${r.name}(${r.args})` }), destructive: true }))) return;
                            void run(() => api.projects.dbDropFunction(id, r.name, r.args), t('function.dropped'));
                          }}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </>
                  )}
                  {tab === 'extensions' && (
                    <>
                      <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                      <td className="px-3 py-2 text-xs">{r.installedVersion || r.defaultVersion}</td>
                      <td className="max-w-[420px] px-3 py-2 text-xs text-muted-foreground">{r.comment}</td>
                      <td className="px-3 py-2">
                        <button aria-label={t('extension.enabledAria', { name: r.name })} type="button" role="switch" aria-checked={r.enabled} disabled={busy}
                          onClick={async () => {
                            if (r.enabled && !(await confirmDialog({ title: t('extension.disableTitle'), description: t('extension.disableConfirm', { name: r.name }), confirmText: t('extension.disable'), destructive: true }))) return;
                            void run(() => api.projects.dbSetExtension(id, { name: r.name, enabled: !r.enabled }), r.enabled ? t('extension.disabledToast') : t('extension.enabledToast'));
                          }}
                          className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${r.enabled ? 'bg-primary' : 'bg-muted-foreground/30'}`}>
                          <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-background transition-transform ${r.enabled ? 'translate-x-4' : 'translate-x-0'}`} />
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create dialogs */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent aria-describedby={undefined} className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {tab === 'indexes' ? t('index.create') : tab === 'triggers' ? t('trigger.create') : t('function.create')}
            </DialogTitle>
          </DialogHeader>

          {tab === 'indexes' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>{t('index.table')}</Label>
                <FormSelect aria-label={t('index.tableAria')} value={ixTable} onChange={(e) => setIxTable(e.target.value)} className="h-9 w-full">
                  <option value="">{t('index.selectTable')}</option>
                  {tables.map((name) => <option key={name} value={name}>{name}</option>)}
                </FormSelect>
              </div>
              <div className="space-y-1.5">
                <Label>{t('index.nameOptional')}</Label>
                <Input value={ixName} onChange={(e) => setIxName(e.target.value)} placeholder="idx_table_column" />
              </div>
              <div className="space-y-1.5">
                <Label>{t('index.columns')}</Label>
                <Input value={ixColumns} onChange={(e) => setIxColumns(e.target.value)} placeholder="email, created_at" /* i18n-lint-disable-line -- column names */ />
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={ixUnique} onChange={(e) => setIxUnique(e.target.checked)} /> {t('index.unique')}
                </label>
                <FormSelect aria-label={t('index.methodAria')} value={ixMethod} onChange={(e) => setIxMethod(e.target.value)} className="h-9">
                  {['btree', 'hash', 'gin', 'gist', 'brin'].map((m) => <option key={m} value={m}>{m}</option>)}
                </FormSelect>
              </div>
            </div>
          )}

          {tab === 'triggers' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>{t('trigger.name')}</Label>
                  <Input value={trName} onChange={(e) => setTrName(e.target.value)} placeholder="on_user_change" />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('trigger.table')}</Label>
                  <FormSelect aria-label={t('trigger.tableAria')} value={trTable} onChange={(e) => setTrTable(e.target.value)} className="h-9 w-full">
                    <option value="">{t('trigger.select')}</option>
                    {tables.map((name) => <option key={name} value={name}>{name}</option>)}
                  </FormSelect>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <FormSelect aria-label={t('trigger.timingAria')} value={trTiming} onChange={(e) => setTrTiming(e.target.value as 'BEFORE' | 'AFTER')} className="h-9">
                  <option value="BEFORE">BEFORE{/* i18n-lint-disable-line -- SQL */}</option>
                  <option value="AFTER">AFTER{/* i18n-lint-disable-line -- SQL */}</option>
                </FormSelect>
                <FormSelect aria-label={t('trigger.forEachAria')} value={trForEach} onChange={(e) => setTrForEach(e.target.value as 'ROW' | 'STATEMENT')} className="h-9">
                  <option value="ROW">FOR EACH ROW{/* i18n-lint-disable-line -- SQL */}</option>
                  <option value="STATEMENT">FOR EACH STATEMENT{/* i18n-lint-disable-line -- SQL */}</option>
                </FormSelect>
                {['INSERT', 'UPDATE', 'DELETE'].map((ev) => (
                  <label key={ev} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={trEvents.includes(ev)}
                      onChange={(e) => setTrEvents((p) => e.target.checked ? [...p, ev] : p.filter((x) => x !== ev))} />
                    {ev}
                  </label>
                ))}
              </div>
              <div className="space-y-1.5">
                <Label>{t('trigger.function')}</Label>
                {triggerFns.length > 0 ? (
                  <FormSelect aria-label={t('trigger.functionAria')} value={trFn} onChange={(e) => setTrFn(e.target.value)} className="h-9 w-full">
                    <option value="">{t('trigger.selectFunction')}</option>
                    {triggerFns.map((f) => <option key={f} value={f}>{f}</option>)}
                  </FormSelect>
                ) : (
                  <>
                    <Input value={trFn} onChange={(e) => setTrFn(e.target.value)} placeholder="my_trigger_fn" />
                    <p className="text-xs text-muted-foreground">{t('trigger.noFunctions')}</p>
                  </>
                )}
              </div>
            </div>
          )}

          {tab === 'functions' && (
            <div className="space-y-1.5">
              <Label>{t('function.statement')}</Label>
              <textarea value={fnSql} onChange={(e) => setFnSql(e.target.value)} spellCheck={false}
                className="h-56 w-full resize-y rounded-md border bg-muted/30 p-3 font-mono text-xs" />
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={busy}>{t('cancel')}</Button>
            <Button disabled={busy} onClick={() => {
              if (tab === 'indexes') {
                const columns = ixColumns.split(',').map((c) => c.trim()).filter(Boolean);
                if (!ixTable || !columns.length) { toast.error(t('index.required')); return; }
                void run(() => api.projects.dbCreateIndex(id, { table: ixTable, columns, unique: ixUnique, method: ixMethod, name: ixName.trim() || undefined }), t('index.created'));
              } else if (tab === 'triggers') {
                if (!trName || !trTable || !trFn || !trEvents.length) { toast.error(t('trigger.required')); return; }
                void run(() => api.projects.dbCreateTrigger(id, { name: trName, table: trTable, timing: trTiming, events: trEvents as any, functionName: trFn, forEach: trForEach }), t('trigger.created'));
              } else {
                void run(() => api.projects.dbCreateFunction(id, fnSql), t('function.created'));
              }
            }}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function DatabasePage() {
  return (
    <Suspense fallback={null}>
      <DatabasePageInner />
    </Suspense>
  );
}
