'use client';

import { copyText } from '@/lib/copy-text';
import { pastedDocument } from '@/lib/json-paste';
import { lastFilledPage, latestRequest } from '@/lib/latest-request';
import { deleteEach } from '@/lib/bulk-delete';
import { useEffect, useState, useRef } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { useLiveProjectRefresh } from '@/lib/use-live-refresh';
import type { DocumentRecord, DocumentListResult } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn, formatCount } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { DocumentsTransfer } from '@/components/documents-transfer';

// ── Insert Document Dialog ──────────────────────────────────

function InsertDocumentDialog({
  open,
  onOpenChange,
  projectId,
  collectionName,
  onInserted,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  collectionName: string;
  onInserted: () => void;
}) {
  const t = useTranslations('documents');
  const tErrors = useTranslations('errors');
  const [json, setJson] = useState('{\n  \n}');
  const [saving, setSaving] = useState(false);

  function prettifyJson() {
    try { setJson(JSON.stringify(JSON.parse(json), null, 2)); } catch { /* not valid yet */ }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    let parsed: Record<string, unknown> | Record<string, unknown>[];
    try {
      parsed = JSON.parse(json);
    } catch {
      toast.error(t('collection.notJson', { example: '{"name": "Ada"}' }));
      return;
    }
    const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    if (!(isObject(parsed) || (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isObject)))) {
      toast.error(t('collection.notObject', { example: '{"name": "Ada"}' }));
      return;
    }
    setSaving(true);
    try {
      await api.projects.insertDocument(projectId, collectionName, parsed);
      const count = Array.isArray(parsed) ? parsed.length : 1;
      toast.success(t('collection.inserted', { count, shown: String(count) }));
      setJson('{\n  \n}');
      onOpenChange(false);
      onInserted();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('common.insertDocument')}</DialogTitle>
          <DialogDescription>
            {t.rich('collection.insertDescription', { name: collectionName, strong: (chunks) => <strong>{chunks}</strong> })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <textarea
            className="w-full h-64 rounded-md border bg-background px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            value={json}
            onChange={(e) => setJson(e.target.value)}
            onBlur={prettifyJson}
            onPaste={(e) => {
              const next = pastedDocument(e.clipboardData.getData('text'), e.currentTarget);
              if (next === null) return;
              e.preventDefault();
              setJson(next);
            }}
            spellCheck={false}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t('common.inserting') : t('common.insert')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Edit Document Dialog ────────────────────────────────────

function EditDocumentDialog({
  open,
  onOpenChange,
  projectId,
  collectionName,
  doc,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  collectionName: string;
  doc: DocumentRecord | null;
  onSaved: () => void;
}) {
  const t = useTranslations('documents');
  const tErrors = useTranslations('errors');
  const [json, setJson] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (doc) setJson(JSON.stringify(doc.data, null, 2));
  }, [doc]);

  function prettifyJson() {
    try { setJson(JSON.stringify(JSON.parse(json), null, 2)); } catch { /* not valid yet */ }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!doc) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(json);
    } catch {
      toast.error(t('common.invalidJson'));
      return;
    }
    setSaving(true);
    try {
      await api.projects.replaceDocument(projectId, collectionName, doc.id, parsed);
      toast.success(t('common.documentSaved'));
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('common.editDocument')}</DialogTitle>
          <DialogDescription>
            {t.rich('collection.editing', { id: doc?.id ?? '', code: (chunks) => <code className="text-xs bg-muted px-1 rounded">{chunks}</code> })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <textarea
            className="w-full h-72 rounded-md border bg-background px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            value={json}
            onChange={(e) => setJson(e.target.value)}
            onBlur={prettifyJson}
            onPaste={(e) => {
              const next = pastedDocument(e.clipboardData.getData('text'), e.currentTarget);
              if (next === null) return;
              e.preventDefault();
              setJson(next);
            }}
            spellCheck={false}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t('common.saving') : t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Collection Documents Panel ──────────────────────────────

export function CollectionDocumentsPanel({
  projectId,
  collectionName,
  onTotalChange,
}: {
  projectId: string;
  collectionName: string;
  /** Called with the unfiltered document count so the sidebar badge stays current. */
  onTotalChange?: (total: number) => void;
}) {
  const t = useTranslations('documents');
  const tErrors = useTranslations('errors');
  // The translators change with the language; documents must not load again for that.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [docs, setDocs] = useState<DocumentListResult | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [page, setPage] = useState(0); // offset-based
  const [insertOpen, setInsertOpen] = useState(false);
  const [editDoc, setEditDoc] = useState<DocumentRecord | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [expandedDoc, setExpandedDoc] = useState<string | null>(null);
  const [selectedDocs, setSelectedDocs] = useState<Set<string>>(new Set());

  const [filterText, setFilterText] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');

  const LIMIT = 50;

  // Reset all per-collection state synchronously when the target changes,
  // so the load effect below only ever runs with fresh values.
  const collectionKey = `${projectId}/${collectionName}`;
  const [prevCollectionKey, setPrevCollectionKey] = useState(collectionKey);
  if (collectionKey !== prevCollectionKey) {
    setPrevCollectionKey(collectionKey);
    setDocs(null);
    setDataLoading(true);
    setPage(0);
    setFilterText('');
    setAppliedFilter('');
    setSelectedDocs(new Set());
    setExpandedDoc(null);
  }

  // Debounce filter
  useEffect(() => {
    const handle = setTimeout(() => setAppliedFilter(filterText.trim()), 350);
    return () => clearTimeout(handle);
  }, [filterText]);

  // ── Load documents ────────────────────────────────────
  useEffect(() => {
    loadDocuments();
  }, [projectId, collectionName, page, appliedFilter]);

  // ── Live updates ──────────────────────────────────────
  // Collection document writes append project activity, which broadcasts on
  // the project channel — refetch so every open tab reflects changes
  // without a manual refresh. Lightly debounced to coalesce bursts.
  useLiveProjectRefresh(projectId, ['collection.'], loadDocuments, 250);

  const requests = useRef(latestRequest()).current;
  const shownKey = `${projectId}/${collectionName}`;
  const shownKeyRef = useRef(shownKey);
  shownKeyRef.current = shownKey;

  async function loadDocuments() {
    // Called by a delete that ended after another list was opened: that one is loaded already.
    if (shownKey !== shownKeyRef.current) return;
    const newest = requests.next();
    setDataLoading(true);
    try {
      let filter: Record<string, unknown> | undefined;
      if (appliedFilter) {
        try {
          filter = JSON.parse(appliedFilter);
        } catch {
          // treat as text search across data field
          // simple containment search not possible without knowing fields
          // Just try as raw JSON filter
          toast.error(text.current.t('collection.filterNotJson', { example: '{"status": "active"}' }));
          setDocs(null);
          setDataLoading(false);
          return;
        }
      }
      const result = await api.projects.collectionDocuments(projectId, collectionName, {
        filter,
        limit: LIMIT,
        offset: page * LIMIT,
      });
      if (!newest()) return;
      const back = lastFilledPage(page, result.data.length, result.total, LIMIT);
      if (back !== null) {
        setPage(back);
        return;
      }
      setDocs(result);
      if (!appliedFilter) onTotalChange?.(result.total);
      // A live refresh keeps the ticks of the documents that are still here.
      const ids = new Set(result.data.map((d) => d.id));
      setSelectedDocs((prev) => new Set([...prev].filter((id) => ids.has(id))));
    } catch (err: any) {
      if (!newest()) return;
      // A refused filter must not leave the previous (unfiltered) list on screen,
      // which reads as "the filter matched everything" (#317).
      if (appliedFilter) setDocs(null);
      toast.error(errorText(err, text.current.tErrors));
    } finally {
      if (newest()) setDataLoading(false);
    }
  }

  async function handleDeleteDoc(docId: string) {
    // A collection document is gone for good: ask first, like a SQL row delete (#175).
    const ok = await confirmDialog({
      title: t('common.deleteDocumentTitle'),
      description: t('collection.deleteDescription', { id: docId, name: collectionName }),
      confirmText: t('common.delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.projects.deleteDocument(projectId, collectionName, docId);
      toast.success(t('common.documentDeleted'));
      loadDocuments();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleBulkDelete() {
    if (selectedDocs.size === 0) return;
    if (!(await confirmDialog({ title: t('collection.bulkTitle'), description: t('collection.bulkConfirm', { count: selectedDocs.size, shown: String(selectedDocs.size) }), destructive: true }))) return;
    // One by one: the bulk endpoint filters by data, not by id.
    const { deleted, failed, reason } = await deleteEach([...selectedDocs], (docId) =>
      api.projects.deleteDocument(projectId, collectionName, docId),
    );
    const refused = { count: failed, shown: String(failed), reason: errorText(reason, tErrors) };
    if (failed > 0) toast.error(deleted > 0 ? t('collection.bulkPartly', { ...refused, deleted: String(deleted) }) : t('collection.bulkFailed', refused));
    else toast.success(t('collection.bulkDeleted', { count: deleted, shown: String(deleted) }));
    setSelectedDocs(new Set());
    void loadDocuments();
  }

  function toggleDocSelection(docId: string) {
    setSelectedDocs((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }

  function toggleSelectAll() {
    if (!docs) return;
    if (selectedDocs.size === docs.data.length) {
      setSelectedDocs(new Set());
    } else {
      setSelectedDocs(new Set(docs.data.map((d) => d.id)));
    }
  }

  const totalPages = docs ? Math.max(1, Math.ceil(docs.total / LIMIT)) : 1;
  const currentPage = page + 1;

  // ── Render ────────────────────────────────────────────

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2" data-tour="project-tables-docs-toolbar">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-mono font-medium text-foreground truncate">{collectionName}</span>
          <Badge variant="secondary" className="h-5 px-1.5 text-xs">
            {formatCount(docs?.total ?? 0)}
          </Badge>
        </div>

        <div className="relative min-w-[14rem] max-w-md flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-8 text-xs font-mono"
            placeholder={t('common.filterPlaceholder', { example: '{"status":"active"}' })}
            value={filterText}
            onChange={(e) => {
              setFilterText(e.target.value);
              setPage(0);
            }}
          />
        </div>

        {selectedDocs.size > 0 && (
          <Button variant="destructive" size="sm" className="h-8 text-xs" onClick={handleBulkDelete}>
            <Trash2 className="mr-1 h-3.5 w-3.5" /> {t('collection.deleteSelected', { count: String(selectedDocs.size) })}
          </Button>
        )}

        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={loadDocuments} title={t('common.refresh')}>
          <RefreshCw className={cn('h-3.5 w-3.5', dataLoading && 'animate-spin')} />
        </Button>

        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setInsertOpen(true)}>
          <Plus className="mr-1 h-3.5 w-3.5" /> {t('common.insert')}
        </Button>
        <DocumentsTransfer
          name={collectionName}
          fetchPage={async (offset, limit) => {
            const filter = appliedFilter ? JSON.parse(appliedFilter) : undefined;
            const result = await api.projects.collectionDocuments(projectId, collectionName, { filter, limit, offset });
            return { rows: result.data.map((d) => d.data), total: result.total };
          }}
          insertMany={async (documents) => ({
            inserted: (await api.projects.insertDocument(projectId, collectionName, documents)).length,
          })}
          onImported={loadDocuments}
        />
      </div>

      {/* Header */}
      <div className="flex items-center justify-between border-b bg-muted/20 px-4 py-1.5">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>{t('collection.total', { count: docs?.total ?? 0 })}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {t('common.pageOf', { page: String(currentPage), pages: String(totalPages) })}
          </span>
          <Button aria-label={t('common.previousPage')}
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button aria-label={t('common.nextPage')}
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            disabled={currentPage >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Document list */}
      <div className="flex-1 overflow-y-auto">
        {dataLoading && !docs ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        ) : !docs || docs.data.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
            <Layers className="h-8 w-8" />
            <p className="text-sm">
              {appliedFilter ? t('common.noMatch') : t('collection.empty')}
            </p>
            {!appliedFilter && (
              <Button variant="outline" size="sm" onClick={() => setInsertOpen(true)}>
                <Plus className="mr-1 h-3.5 w-3.5" /> {t('common.insertDocument')}
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y">
            {/* Select all */}
            <div className="flex items-center gap-2 px-4 py-1 bg-muted/10 border-b">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 rounded border-muted-foreground"
                checked={docs.data.length > 0 && selectedDocs.size === docs.data.length}
                onChange={toggleSelectAll}
              />
              <span className="text-xs text-muted-foreground">{t('collection.selectAll')}</span>
            </div>

            {docs.data.map((doc) => {
              const isExpanded = expandedDoc === doc.id;
              const dataStr = JSON.stringify(doc.data, null, 2);
              const preview = JSON.stringify(doc.data);
              const isSelected = selectedDocs.has(doc.id);

              return (
                <div
                  key={doc.id}
                  className={cn(
                    'group transition-colors',
                    isSelected && 'bg-selected',
                  )}
                >
                  <div className="flex items-start gap-2 px-4 py-2">
                    <input
                      type="checkbox"
                      className="mt-1 h-3.5 w-3.5 rounded border-muted-foreground"
                      checked={isSelected}
                      onChange={() => toggleDocSelection(doc.id)}
                    />
                    <div
                      className="flex-1 min-w-0 cursor-pointer"
                      onClick={() => setExpandedDoc(isExpanded ? null : doc.id)}
                    >
                      <div className="flex items-center gap-2">
                        <code className="text-xs text-muted-foreground font-mono">{doc.id}</code>
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(doc.created_at)}
                        </span>
                      </div>
                      {isExpanded ? (
                        <pre className="mt-2 text-xs font-mono whitespace-pre-wrap break-all bg-muted/30 rounded-md p-3 max-h-96 overflow-y-auto">
                          {dataStr}
                        </pre>
                      ) : (
                        <p className="mt-0.5 text-xs text-muted-foreground truncate font-mono max-w-[600px]">
                          {preview.length > 200 ? preview.slice(0, 200) + '...' : preview}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title={t('common.copyId')}
                        onClick={() => void copyText(doc.id, t('common.idCopied'))}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title={t('common.edit')}
                        onClick={() => {
                          setEditDoc(doc);
                          setEditOpen(true);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-destructive"
                        title={t('common.delete')}
                        onClick={() => handleDeleteDoc(doc.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Dialogs ── */}
      <InsertDocumentDialog
        open={insertOpen}
        onOpenChange={setInsertOpen}
        projectId={projectId}
        collectionName={collectionName}
        onInserted={loadDocuments}
      />
      <EditDocumentDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        projectId={projectId}
        collectionName={collectionName}
        doc={editDoc}
        onSaved={loadDocuments}
      />
    </div>
  );
}
