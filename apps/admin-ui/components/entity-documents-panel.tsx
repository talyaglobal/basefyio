'use client';

import { copyText } from '@/lib/copy-text';
import { pastedDocument } from '@/lib/json-paste';
import { lastFilledPage, latestRequest } from '@/lib/latest-request';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useEffect, useState, useRef } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { api } from '@/lib/api';
import type { EntityDefinitionInfo, DataEngineDoc, DataEnginePage } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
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
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ScrollText,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { EntityVectorsDialog } from '@/components/entity-vectors-dialog';
import { DocumentsTransfer } from '@/components/documents-transfer';
import { withoutEnvelope } from '@/lib/data-transfer';
import { EntityDeleteError, purgeDeletedDocuments, storedDocumentCounts, type EntityDocumentsApi } from '@/lib/entity-delete';

// ── Insert Document Dialog ──────────────────────────────────

function InsertDocDialog({
  open,
  onOpenChange,
  projectId,
  entityName,
  onInserted,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  entityName: string;
  onInserted: () => void;
}) {
  const t = useTranslations('documents');
  const tErrors = useTranslations('errors');
  const [json, setJson] = useState('{\n  \n}');
  const [saving, setSaving] = useState(false);

  function prettifyJson() {
    try {
      const parsed = JSON.parse(json);
      setJson(JSON.stringify(parsed, null, 2));
    } catch { /* not valid yet */ }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(json); } catch { toast.error(t('common.invalidJson')); return; }
    setSaving(true);
    try {
      await api.projects.insertDataEngineDocument(projectId, entityName, parsed);
      toast.success(t('entity.inserted'));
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
          <DialogDescription>{t.rich('entity.insertDescription', { name: entityName, strong: (chunks) => <strong>{chunks}</strong> })}</DialogDescription>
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
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={saving}>{saving ? t('common.inserting') : t('common.insert')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Edit Document Dialog ────────────────────────────────────

function EditDocDialog({
  open,
  onOpenChange,
  projectId,
  entityName,
  doc,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  entityName: string;
  doc: DataEngineDoc | null;
  onSaved: () => void;
}) {
  const t = useTranslations('documents');
  const tErrors = useTranslations('errors');
  const [json, setJson] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!doc) return;
    const { _id, _entity, _projectId, _schemaVersion, _version, _eventSequence, _status, _createdAt, _updatedAt, _createdBy, _deletedAt, ...userData } = doc;
    setJson(JSON.stringify(userData, null, 2));
  }, [doc]);

  function prettifyJson() {
    try {
      const parsed = JSON.parse(json);
      setJson(JSON.stringify(parsed, null, 2));
    } catch { /* not valid yet */ }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!doc) return;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(json); } catch { toast.error(t('common.invalidJson')); return; }
    setSaving(true);
    try {
      await api.projects.replaceDataEngineDocument(projectId, entityName, doc._id, parsed);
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
            {t.rich('entity.editing', { id: doc?._id ?? '', code: (chunks) => <code className="text-xs bg-muted px-1 rounded">{chunks}</code> })}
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
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={saving}>{saving ? t('common.saving') : t('common.save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The whole entity delete: count what is stored, confirm, remove the soft-deleted documents, delete the definition.
 * Shared by the panel's header button and the sidebar row menu. Resolves true once the entity is gone.
 */
export async function deleteEntityWithConfirm(
  projectId: string,
  entityName: string,
  t: Translator<'documents.entity'>,
  tErrors: Translator<'errors'>,
  displayName?: string,
): Promise<boolean> {
  const label = displayName ?? entityName;
  const documents: EntityDocumentsApi = {
    list: (opts) => api.projects.dataEngineDocuments(projectId, entityName, opts),
    purge: (ids) => api.projects.purgeDataEngineDocuments(projectId, entityName, ids),
  };
  try {
    // Counted afresh: the list on screen may be filtered, and never includes deleted documents.
    const { live, deleted } = await storedDocumentCounts(documents);
    if (live > 0) {
      toast.error(t('hasDocuments', { count: live, shown: String(live), name: entityName }));
      return false;
    }
    const ok = await confirmDialog({
      title: t('deleteTitle'),
      description: (
        <>
          {t.rich(deleted > 0 ? 'deleteDescriptionStored' : 'deleteDescription', {
            label,
            name: entityName,
            count: deleted,
            shown: String(deleted),
            strong: (chunks) => <strong>{chunks}</strong>,
            code: (chunks) => <code className="font-mono text-xs">{chunks}</code>,
          })}
        </>
      ),
      confirmText: deleted > 0 ? t('removeAndDelete') : t('delete'),
      destructive: true,
    });
    if (!ok) return false;
    if (deleted > 0) await purgeDeletedDocuments(documents);
    await api.projects.deleteEntityDefinition(projectId, entityName);
    toast.success(t('deleted', { label }));
    return true;
  } catch (err: any) {
    toast.error(err instanceof EntityDeleteError && err.key ? t(err.key) : errorText(err, tErrors));
    return false;
  }
}

// ── Entity Documents Panel ──────────────────────────────────

export function EntityDocumentsPanel({
  projectId,
  entityName,
  onDeleted,
}: {
  projectId: string;
  entityName: string;
  /** Called after the entity definition itself was deleted (#355). */
  onDeleted?: () => void;
}) {
  const t = useTranslations('documents');
  const tEntity = useTranslations('documents.entity');
  const tErrors = useTranslations('errors');
  // The translators change with the language; documents must not load again for that.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const [entity, setEntity] = useState<EntityDefinitionInfo | null>(null);
  const [docs, setDocs] = useState<DataEnginePage | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [page, setPage] = useState(0);
  const [insertOpen, setInsertOpen] = useState(false);
  const [editDoc, setEditDoc] = useState<DataEngineDoc | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [expandedDoc, setExpandedDoc] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [vectorsOpen, setVectorsOpen] = useState(false);

  const LIMIT = 50;

  // Reset state when the target entity (or project) changes — render-phase reset
  // so the document load effect below runs once with fresh state.
  const entityKey = `${projectId}/${entityName}`;
  const [prevEntityKey, setPrevEntityKey] = useState(entityKey);
  if (entityKey !== prevEntityKey) {
    setPrevEntityKey(entityKey);
    setEntity(null);
    setDocs(null);
    setPage(0);
    setFilterText('');
    setAppliedFilter('');
    setExpandedDoc(null);
    setEditDoc(null);
    setEditOpen(false);
    setInsertOpen(false);
    setVectorsOpen(false);
  }

  // Debounce filter
  useEffect(() => {
    const h = setTimeout(() => setAppliedFilter(filterText.trim()), 350);
    return () => clearTimeout(h);
  }, [filterText]);

  // Load entity definition (for display name / badges / description)
  useEffect(() => {
    let cancelled = false;
    api.projects
      .getEntityDefinition(projectId, entityName)
      .then((info) => { if (!cancelled) setEntity(info); })
      .catch(() => { /* header falls back to the logical name */ });
    return () => { cancelled = true; };
  }, [projectId, entityName]);

  // Load documents
  useEffect(() => {
    loadDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, entityName, page, appliedFilter]);

  const requests = useRef(latestRequest()).current;
  const shownKey = `${projectId}/${entityName}`;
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
        try { filter = JSON.parse(appliedFilter); } catch {
          toast.error(text.current.t('entity.filterNotJson'));
          setDataLoading(false);
          return;
        }
      }
      const result = await api.projects.dataEngineDocuments(projectId, entityName, {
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
    } catch (err: any) {
      if (!newest()) return;
      toast.error(errorText(err, text.current.tErrors));
    } finally {
      if (newest()) setDataLoading(false);
    }
  }

  async function handleDeleteDoc(docId: string) {
    const ok = await confirmDialog({
      title: t('common.deleteDocumentTitle'),
      description: (
        <>
          {t.rich('entity.deleteDocument', {
            id: docId,
            name: entityName,
            code: (chunks) => <code className="font-mono text-xs">{chunks}</code>,
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </>
      ),
      confirmText: t('common.delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.projects.deleteDataEngineDocument(projectId, entityName, docId);
      toast.success(t('common.documentDeleted'));
      loadDocuments();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleDeleteEntity() {
    if (await deleteEntityWithConfirm(projectId, entityName, tEntity, tErrors, entity?.displayName)) onDeleted?.();
  }

  const totalPages = docs ? Math.max(1, Math.ceil(docs.total / LIMIT)) : 1;
  const currentPage = page + 1;

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {/* Entity header */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2">
        <div className="min-w-[14rem] flex-1 break-words">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">{entity?.displayName ?? entityName}</h2>
            {entity && (
              <>
                <Badge variant="outline" className="text-xs">v{entity.schemaVersion}</Badge>
                <Badge variant="secondary" className="text-xs">{entity.storageStrategy}</Badge>
              </>
            )}
          </div>
          {entity?.description && (
            <p className="text-xs text-muted-foreground mt-0.5">{entity.description}</p>
          )}
          {/* The records API of this entity, like the REST path shown for SQL tables (#354). */}
          <p className="mt-0.5 font-mono text-xs text-muted-foreground" data-testid="entity-api-path">
            {t('entity.apiPath', { path: `/api/v1/projects/${projectId}/data/${entityName}` })}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 text-xs text-destructive hover:text-destructive"
          onClick={() => void handleDeleteEntity()}
          title={t('entity.deleteHint')}
        >
          <Trash2 className="mr-1 h-3.5 w-3.5" /> {t('entity.delete')}
        </Button>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2" data-tour="project-tables-entity-toolbar">
        <div className="relative min-w-[14rem] max-w-md flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-8 text-xs font-mono"
            placeholder={t('common.filterPlaceholder', { example: '{"status":"active"}' })}
            value={filterText}
            onChange={(e) => { setFilterText(e.target.value); setPage(0); }}
          />
        </div>
        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setInsertOpen(true)}>
          <Plus className="mr-1 h-3.5 w-3.5" /> {t('common.insert')}
        </Button>
        <DocumentsTransfer
          name={entityName}
          fetchPage={async (offset, limit) => {
            const filter = appliedFilter ? JSON.parse(appliedFilter) : undefined;
            const result = await api.projects.dataEngineDocuments(projectId, entityName, { filter, limit, offset });
            return { rows: result.data.map(withoutEnvelope), total: result.total };
          }}
          insertMany={(documents) => api.projects.bulkInsertDataEngineDocuments(projectId, entityName, documents)}
          onImported={loadDocuments}
        />
        <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setVectorsOpen(true)} title={t('entity.vectorsHint')}>
          <Sparkles className="mr-1 h-3.5 w-3.5" /> {t('entity.vectors')}
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={loadDocuments} title={t('common.refresh')}>
          <RefreshCw className={cn('h-3.5 w-3.5', dataLoading && 'animate-spin')} />
        </Button>
      </div>

      {/* Pagination header */}
      <div className="flex items-center justify-between border-b bg-muted/20 px-4 py-1.5">
        <span className="text-xs text-muted-foreground">{t('entity.total', { count: docs?.total ?? 0, shown: String(docs?.total ?? 0) })}</span>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{t('common.pageOf', { page: String(currentPage), pages: String(totalPages) })}</span>
          <Button aria-label={t('common.previousPage')} variant="ghost" size="icon" className="h-6 w-6" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button aria-label={t('common.nextPage')} variant="ghost" size="icon" className="h-6 w-6" disabled={currentPage >= totalPages} onClick={() => setPage((p) => p + 1)}>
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
            <ScrollText className="h-8 w-8" />
            <p className="text-sm">{appliedFilter ? t('common.noMatch') : t('entity.empty')}</p>
            {!appliedFilter && (
              <Button variant="outline" size="sm" onClick={() => setInsertOpen(true)}>
                <Plus className="mr-1 h-3.5 w-3.5" /> {t('common.insertDocument')}
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y">
            {docs.data.map((doc) => {
              const isExpanded = expandedDoc === doc._id;
              const { _id, _entity, _projectId, _schemaVersion, _version, _eventSequence, _status, _createdAt, _updatedAt, _createdBy, _deletedAt, ...userData } = doc;
              const preview = JSON.stringify(userData);
              const full = JSON.stringify(userData, null, 2);

              return (
                <div key={doc._id} className="group transition-colors hover:bg-muted/30">
                  <div className="flex items-start gap-2 px-4 py-2">
                    <div
                      className="flex-1 min-w-0 cursor-pointer"
                      onClick={() => setExpandedDoc(isExpanded ? null : doc._id)}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <code className="text-xs text-muted-foreground font-mono">{doc._id}</code>
                        <Badge variant={doc._status === 'active' ? 'default' : 'secondary'} className="h-4 px-1 text-xs">
                          {doc._status}
                        </Badge>
                        <span className="text-xs text-muted-foreground">v{doc._version}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(doc._createdAt)}
                        </span>
                      </div>
                      {isExpanded ? (
                        <pre className="mt-2 text-xs font-mono whitespace-pre-wrap break-all bg-muted/30 rounded-md p-3 max-h-96 overflow-y-auto">
                          {full}
                        </pre>
                      ) : (
                        <p className="mt-0.5 text-xs text-muted-foreground truncate font-mono max-w-[600px]">
                          {preview.length > 200 ? preview.slice(0, 200) + '...' : preview}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={t('common.copyId')}
                        onClick={() => void copyText(doc._id, t('common.idCopied'))}>
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={t('common.edit')}
                        onClick={() => { setEditDoc(doc); setEditOpen(true); }}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title={t('common.delete')}
                        onClick={() => handleDeleteDoc(doc._id)}>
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

      {/* Dialogs */}
      <InsertDocDialog open={insertOpen} onOpenChange={setInsertOpen} projectId={projectId} entityName={entityName} onInserted={loadDocuments} />
      <EntityVectorsDialog
        open={vectorsOpen}
        onOpenChange={setVectorsOpen}
        projectId={projectId}
        entityName={entityName}
        fields={entity?.fields ?? []}
      />
      <EditDocDialog open={editOpen} onOpenChange={setEditOpen} projectId={projectId} entityName={entityName} doc={editDoc} onSaved={loadDocuments} />
    </div>
  );
}
