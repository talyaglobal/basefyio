'use client';

import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Alert } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { csvCell } from '@/lib/csv-download';
import { NETWORK_ERROR_MESSAGE, isNetworkError } from '@/lib/network-error';
import { dbErrorText } from '@/lib/db-error';
import { errorText } from '@/lib/i18n/error-text';
import { columnWidth } from '@/lib/column-widths';
import { defaultTable, tableFromKey } from '@/lib/table-key';
import { clampCell, nextCell, type CellPos } from '@/lib/grid-keys';
import { useLocale, useTranslations } from 'next-intl';
import { rlsOffBanner, type RlsPolicyTable } from '@/lib/rls-policies';
import { useLiveProjectRefresh } from '@/lib/use-live-refresh';
import type {
  TableInfo,
  ColumnInfo,
  TableRows,
  ForeignKeyInfo,
  CollectionInfo,
  EntityDefinitionInfo,
} from '@/lib/types';
import { CollectionDocumentsPanel } from '@/components/collection-documents-panel';
import { EntityDocumentsPanel, deleteEntityWithConfirm } from '@/components/entity-documents-panel';
import { EntityVectorsDialog } from '@/components/entity-vectors-dialog';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/ui/status-badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { formatNumber } from '@/lib/format';
import { ImportDataDialog } from '@/components/import-data-dialog';
import { onDemand } from '@/components/on-demand';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Braces,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Key,
  Link2,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Shield,
  Sparkles,
  Table2,
  Trash2,
  X,
  Upload as ImportIcon,
  CopyMinus,
  CircleHelp,
  Download,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldTypeSelector } from '@/components/field-type-selector';
import { DEFAULT_SUGGESTIONS } from '@/lib/pg-field-types';
import { FormSelect } from '@/components/ui/form-select';
import { useProject } from '@/contexts/project-context';
import { DEFAULT_PAGE_SIZE, clampPageSize, pageSizeOptions } from '@/lib/page-size';
import { deleteEach } from '@/lib/bulk-delete';
import { TABLE_EXPORT_MAX, collectTableRows } from '@/lib/table-export';
import { lastFilledPage } from '@/lib/latest-request';
import { followSelection, itemToOpen } from '@/lib/grid-selection';
import { readPreference, savePreference } from '@/lib/preferences';

// Opened now and then: their code and their texts come when they are first opened.
const CreateTableDialog = onDemand({
  load: () => import('@/components/create-table-dialog').then((m) => m.CreateTableDialog),
  messages: { tableCreate: (locale) => import(`../messages/${locale}/tableCreate.json`) },
});
const CreateEntityDialog = onDemand({
  load: () => import('@/components/create-entity-dialog').then((m) => m.CreateEntityDialog),
  messages: { tableCreate: (locale) => import(`../messages/${locale}/tableCreate.json`) },
});
const DuplicateCleanerDialog = onDemand({
  load: () => import('@/components/duplicate-cleaner-dialog').then((m) => m.DuplicateCleanerDialog),
  messages: { tableDedupe: (locale) => import(`../messages/${locale}/tableDedupe.json`) },
});

interface TableEditorProps {
  projectId: string;
  /** Deep-link target: `sql:users`, `nosql:posts`, or `entity:customers`. Consumed once. */
  initialOpen?: string | null;
  /** Initial kind filter: 'sql' | 'nosql' | 'entity'. */
  initialFilter?: string | null;
}

/** The unified editor browses three kinds of data objects in one place. */
type DataKind = 'sql' | 'nosql' | 'entity';

function keyOf(kind: DataKind, name: string): string {
  return `${kind}:${name}`;
}

/** Parse an item key; bare names (legacy persisted state) are SQL tables. */
function parseKey(key: string): { kind: DataKind; name: string } {
  const idx = key.indexOf(':');
  if (idx > 0) {
    const kind = key.slice(0, idx);
    if (kind === 'sql' || kind === 'nosql' || kind === 'entity') {
      return { kind, name: key.slice(idx + 1) };
    }
  }
  return { kind: 'sql', name: key };
}

/**
 * Client-side check of a typed cell value so the user hears "not an integer"
 * before a round trip. Returns which message of `tableEditor.cell` says so, or null when the value is
 * fine (or the type is one we do not pre-check; the server stays the authority).
 */
function cellTypeError(type: string, raw: string): 'wholeNumber' | 'number' | null {
  const v = raw.trim();
  if (v === '' || v === 'NULL') return null;
  const t = type.toLowerCase();
  if (/^(smallint|integer|int|int2|int4|int8|bigint|serial|bigserial|smallserial)$/.test(t)) {
    return /^[+-]?\d+$/.test(v) ? null : 'wholeNumber';
  }
  if (/^(numeric|decimal|real|float4|float8|double precision)/.test(t)) {
    // Postgres stores these too, and shows them as text.
    if (/^(nan|[+-]?inf(inity)?)$/i.test(v)) return null;
    return Number.isFinite(Number(v)) ? null : 'number';
  }
  return null;
}

// ── Add Column Dialog ──────────────────────────────────────

function AddColumnDialog({
  open,
  onOpenChange,
  projectId,
  tableName,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  tableName: string;
  onAdded: () => void;
}) {
  const t = useTranslations('tableEditor');
  const tErrors = useTranslations('errors');
  const [name, setName] = useState('');
  const [type, setType] = useState('text');
  const [nullable, setNullable] = useState(true);
  const [defaultValue, setDefaultValue] = useState('');
  const [isUnique, setIsUnique] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<'addColumn.nameRequired' | 'columnNameRule' | null>(null);

  function reset() {
    setName('');
    setNameError(null);
    setType('text');
    setNullable(true);
    setDefaultValue('');
    setIsUnique(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setNameError('addColumn.nameRequired');
      return;
    }
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name.trim())) {
      setNameError('columnNameRule');
      return;
    }
    setNameError(null);
    setSaving(true);
    try {
      await api.projects.addColumn(projectId, tableName, {
        name: name.trim(),
        type,
        nullable,
        defaultValue: defaultValue || undefined,
        isUnique,
      });
      toast.success(t('addColumn.added', { name }));
      reset();
      onOpenChange(false);
      onAdded();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('addColumn.title')}</DialogTitle>
          <DialogDescription>
            {t.rich('addColumn.description', {
              name: tableName,
              table: (chunks) => <span className="font-mono font-semibold">{chunks}</span>,
            })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="add-column-name">{t('column.name')}</Label>
            <Input
              id="add-column-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(null);
              }}
              placeholder="column_name"
              aria-invalid={!!nameError}
              aria-describedby={nameError ? 'add-column-name-error' : undefined}
              className={nameError ? 'border-destructive' : undefined}
            />
            {nameError && (
              <p id="add-column-name-error" role="alert" className="text-xs text-destructive">
                {t(nameError)}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>{t('column.type')}</Label>
            <FieldTypeSelector value={type} onValueChange={setType} />
          </div>
          <div className="space-y-1.5">
            <Label>{t('column.defaultValue')}</Label>
            <Input
              value={defaultValue}
              onChange={(e) => setDefaultValue(e.target.value)}
              placeholder={t('addColumn.optional')}
              list="add-col-defaults"
            />
            {DEFAULT_SUGGESTIONS[type] && (
              <datalist id="add-col-defaults">
                {DEFAULT_SUGGESTIONS[type].map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            )}
          </div>
          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={nullable}
                onChange={(e) => setNullable(e.target.checked)}
                className="rounded"
              />
              {t('column.nullable')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={isUnique}
                onChange={(e) => setIsUnique(e.target.checked)}
                className="rounded"
              />
              {t('column.unique')}
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t('adding') : t('addColumn.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Column Side Panel ──────────────────────────────────────

function ColumnSidePanel({
  columns,
  tables,
  projectId,
  tableName,
  onClose,
  onUpdated,
  onAddColumn,
}: {
  columns: ColumnInfo[];
  tables: TableInfo[];
  projectId: string;
  tableName: string;
  onClose: () => void;
  onUpdated: () => void;
  onAddColumn: () => void;
}) {
  const t = useTranslations('tableEditor');
  const tErrors = useTranslations('errors');
  const [editingCol, setEditingCol] = useState<ColumnInfo | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [nullable, setNullable] = useState(true);
  const [defaultValue, setDefaultValue] = useState('');
  const [isUnique, setIsUnique] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const [foreignKeys, setForeignKeys] = useState<ForeignKeyInfo[]>([]);
  const [fkLoading, setFkLoading] = useState(false);
  const [addFkOpen, setAddFkOpen] = useState(false);

  useEffect(() => {
    api.projects.getForeignKeys(projectId, tableName).then(setForeignKeys).catch(() => setForeignKeys([]));
  }, [projectId, tableName]);

  async function reloadFks() {
    setFkLoading(true);
    try {
      const fks = await api.projects.getForeignKeys(projectId, tableName);
      setForeignKeys(fks);
    } finally {
      setFkLoading(false);
    }
  }

  function startEdit(col: ColumnInfo) {
    setEditingCol(col);
    setName(col.name);
    setType(col.type);
    setNullable(col.nullable);
    setDefaultValue(col.defaultValue ?? '');
    setIsUnique(!!col.isUnique);
    setConfirmDelete(null);
  }

  function cancelEdit() {
    setEditingCol(null);
    setConfirmDelete(null);
  }

  async function saveEdit() {
    if (!editingCol) return;
    setSaving(true);
    try {
      const changes: Record<string, unknown> = {};
      if (name !== editingCol.name) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
          toast.error(t('columnNameRule'));
          return;
        }
        changes.name = name;
      }
      if (type !== editingCol.type) changes.type = type;
      if (nullable !== editingCol.nullable) changes.nullable = nullable;
      const newDefault = defaultValue || null;
      if (newDefault !== editingCol.defaultValue) changes.defaultValue = newDefault;
      if (isUnique !== !!editingCol.isUnique) changes.isUnique = isUnique;

      if (Object.keys(changes).length === 0) {
        setEditingCol(null);
        return;
      }

      await api.projects.editColumn(projectId, tableName, editingCol.name, changes);
      toast.success(t('columns.updated', { name: String(changes.name ?? editingCol.name) }));
      setEditingCol(null);
      onUpdated();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(colName: string) {
    if (confirmDelete !== colName) {
      setConfirmDelete(colName);
      return;
    }
    setSaving(true);
    try {
      await api.projects.deleteColumn(projectId, tableName, colName);
      toast.success(t('columns.deleted', { name: colName }));
      if (editingCol?.name === colName) setEditingCol(null);
      setConfirmDelete(null);
      onUpdated();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex w-full flex-col bg-card md:absolute md:inset-y-0 md:left-auto md:right-0 md:z-30 md:w-72 md:border-l md:shadow-float xl:static xl:z-auto xl:shrink-0 xl:shadow-none">
      {/* Panel header (full screen below 768px, over the grid below 1280px) */}
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Columns3 className="h-4 w-4" />
          {t('columns.title')}
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onAddColumn} title={t('columns.add')}>
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button aria-label={t('columns.close')} size="icon" variant="ghost" className="h-7 w-7" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Column list or edit form */}
      <div className="flex-1 overflow-y-auto">
        {editingCol ? (
          <div className="p-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('columns.editing')}</span>
              <Button size="sm" variant="ghost" className="h-6 text-xs px-2" onClick={cancelEdit}>
                {t('columns.back')}
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">{t('column.name')}</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-8 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">{t('column.type')}</Label>
              <FieldTypeSelector value={type} onValueChange={setType} compact />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">{t('column.defaultValue')}</Label>
              <Input
                value={defaultValue}
                onChange={(e) => setDefaultValue(e.target.value)}
                placeholder={t('columns.noDefault')}
                className="h-8 text-sm"
                list={`edit-col-defaults-${editingCol.name}`}
              />
              {DEFAULT_SUGGESTIONS[type] && (
                <datalist id={`edit-col-defaults-${editingCol.name}`}>
                  {DEFAULT_SUGGESTIONS[type].map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              )}
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={nullable}
                onChange={(e) => setNullable(e.target.checked)}
                className="rounded"
                disabled={editingCol.isPrimary}
              />
              {t('column.nullable')}
            </label>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={isUnique}
                onChange={(e) => setIsUnique(e.target.checked)}
                className="rounded"
                disabled={editingCol.isPrimary}
              />
              {t('column.unique')}
            </label>

            {editingCol.isPrimary && (
              <Badge variant="secondary" className="text-warning-text text-xs">
                <Key className="mr-1 h-3 w-3" /> {t('columns.primaryKey')}
              </Badge>
            )}

            <div className="flex flex-col gap-2 pt-2 border-t">
              <Button size="sm" onClick={saveEdit} disabled={saving}>
                {saving ? t('columns.saving') : t('columns.save')}
              </Button>
              <Button
                size="sm"
                variant={confirmDelete === editingCol.name ? 'destructive' : 'outline'}
                onClick={() => handleDelete(editingCol.name)}
                disabled={saving}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                {confirmDelete === editingCol.name ? t('columns.confirmDelete') : t('columns.delete')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="p-1 space-y-0.5">
            {columns.map((col) => (
              <button
                key={col.name}
                onClick={() => startEdit(col)}
                className="group flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    {col.isPrimary && <Key className="h-3 w-3 shrink-0 text-warning-text" />}
                    <span className="font-medium truncate">{col.name}</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="text-xs text-muted-foreground">{col.type === 'USER-DEFINED' && col.udtName ? col.udtName : col.type}</span>
                    {col.isGenerated && <span className="text-xs text-muted-foreground font-mono">{t('columns.flags.generated')}</span>}
                    {col.nullable && (
                      <span className="text-xs text-muted-foreground font-mono">{t('columns.flags.nullable')}</span>
                    )}
                    {col.isUnique && (
                      <span className="text-xs text-success-text font-mono">{t('columns.flags.unique')}</span>
                    )}
                    {col.defaultValue && (
                      <span className="text-xs text-muted-foreground truncate max-w-[100px]">
                        = {col.defaultValue}
                      </span>
                    )}
                  </div>
                </div>
                <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground/0 group-hover:text-muted-foreground transition-colors" />
              </button>
            ))}
          </div>
        )}

        {/* Relations (Foreign Keys) */}
        <div className="border-t mt-2 pt-3">
          <div className="flex items-center justify-between px-3 mb-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Link2 className="h-4 w-4 text-muted-foreground" />
              {t('relations.title')}
            </div>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setAddFkOpen(true)} title={t('relations.add')}>
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="p-1 space-y-1 max-h-32 overflow-y-auto">
            {fkLoading ? (
              <div className="flex justify-center py-4">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            ) : foreignKeys.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">{t('relations.none')}</p>
            ) : (
              foreignKeys.map((fk) => (
                <div key={fk.constraintName} className="group flex items-center justify-between rounded-md px-3 py-2 text-xs hover:bg-accent">
                  <span className="truncate">
                    <span className="font-medium">{fk.columnName}</span>
                    <span className="text-muted-foreground"> → </span>
                    <span className="font-mono">{fk.foreignTableName}.{fk.foreignColumnName}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-destructive hover:text-destructive"
                    aria-label={t('relations.remove')}
                    onClick={async () => {
                      try {
                        await api.projects.deleteForeignKey(projectId, tableName, fk.constraintName);
                        toast.success(t('relations.removed'));
                        reloadFks();
                        onUpdated();
                      } catch (err: any) {
                        toast.error(errorText(err, tErrors));
                      }
                    }}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <AddForeignKeyDialog
        open={addFkOpen}
        onOpenChange={setAddFkOpen}
        projectId={projectId}
        tableName={tableName}
        tables={tables}
        columns={columns}
        onAdded={() => {
          reloadFks();
          onUpdated();
        }}
      />
    </div>
  );
}

// ── Add Foreign Key Dialog ─────────────────────────────────────────────────

function AddForeignKeyDialog({
  open,
  onOpenChange,
  projectId,
  tableName,
  tables,
  columns,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  tableName: string;
  tables: TableInfo[];
  columns: ColumnInfo[];
  onAdded: () => void;
}) {
  const t = useTranslations('tableEditor');
  const tErrors = useTranslations('errors');
  const [columnName, setColumnName] = useState('');
  const [foreignTableName, setForeignTableName] = useState('');
  const [foreignColumns, setForeignColumns] = useState<ColumnInfo[]>([]);
  const [foreignColumnName, setForeignColumnName] = useState('');
  const [saving, setSaving] = useState(false);

  function reset() {
    setColumnName('');
    setForeignTableName('');
    setForeignColumns([]);
    setForeignColumnName('');
  }

  useEffect(() => {
    // The column belongs to the table that was chosen before: never keep it for another one.
    setForeignColumns([]);
    setForeignColumnName('');
    if (!foreignTableName) return;
    let current = true;
    api.projects
      .columns(projectId, foreignTableName)
      .then((cols) => current && setForeignColumns(cols))
      .catch((err: any) => current && toast.error(errorText(err, tErrors, { fallback: t('addForeignKey.columnsFailed', { name: foreignTableName }) })));
    return () => {
      current = false;
    };
  }, [projectId, foreignTableName]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!columnName || !foreignTableName || !foreignColumnName) {
      toast.error(t('addForeignKey.required'));
      return;
    }
    setSaving(true);
    try {
      await api.projects.addForeignKey(projectId, tableName, {
        columnName,
        foreignTableName,
        foreignColumnName,
      });
      toast.success(t('addForeignKey.added'));
      reset();
      onOpenChange(false);
      onAdded();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('addForeignKey.title')}</DialogTitle>
          <DialogDescription>
            {t.rich('addForeignKey.description', {
              name: tableName,
              table: (chunks) => <span className="font-mono font-semibold">{chunks}</span>,
            })}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('addForeignKey.column')}</Label>
            <FormSelect aria-label={t('addForeignKey.column')}
              value={columnName}
              onChange={(e) => setColumnName(e.target.value)}
              className="h-9 w-full"
              required
>
              <option value="">{t('addForeignKey.selectColumn')}</option>
              {columns.map((c) => (
                <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
              ))}
            </FormSelect>
          </div>
          <div className="space-y-1.5">
            <Label>{t('addForeignKey.table')}</Label>
            <FormSelect aria-label={t('addForeignKey.table')}
              value={foreignTableName}
              onChange={(e) => setForeignTableName(e.target.value)}
              className="h-9 w-full"
              required
>
              <option value="">{t('addForeignKey.selectTable')}</option>
              {tables.map(({ name }) => (
                <option key={name} value={name}>{name === tableName ? t('addForeignKey.thisTable', { name }) : name}</option>
              ))}
            </FormSelect>
          </div>
          <div className="space-y-1.5">
            <Label>{t('addForeignKey.foreignColumn')}</Label>
            <FormSelect aria-label={t('addForeignKey.foreignColumn')}
              value={foreignColumnName}
              onChange={(e) => setForeignColumnName(e.target.value)}
              className="h-9 w-full"
              required
              disabled={!foreignTableName}
>
              <option value="">{t('addForeignKey.selectColumn')}</option>
              {foreignColumns.map((c) => (
                <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
              ))}
            </FormSelect>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t('adding') : t('addForeignKey.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Main Table Editor ──────────────────────────────────────

export function TableEditor({ projectId, initialOpen = null, initialFilter = null }: TableEditorProps) {
  const t = useTranslations('tableEditor');
  const locale = useLocale();
  const tRls = useTranslations('rlsPolicies');
  const tEntity = useTranslations('documents.entity');
  const tErrors = useTranslations('errors');
  /** A lost connection in words, whichever layer reported it. */
  const failure = (err: unknown, fallback?: string) =>
    errorText(isNetworkError(err) ? new Error(NETWORK_ERROR_MESSAGE) : err, tErrors, { fallback });
  /** What a refused row change says: Postgres's reason in plain words, else the server's sentence. */
  const rowFailure = (err: any, column?: string) =>
    dbErrorText(String(err?.message ?? ''), t, column) ?? errorText(err, tErrors);
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [collections, setCollections] = useState<CollectionInfo[]>([]);
  const [entities, setEntities] = useState<EntityDefinitionInfo[]>([]);
  const [kindFilter, setKindFilter] = useState<'all' | DataKind>(
    initialFilter === 'sql' || initialFilter === 'nosql' || initialFilter === 'entity'
      ? initialFilter
      : 'all',
  );
  // Deep-link target is consumed once; later refreshes restore normally.
  const initialOpenRef = useRef<string | null>(initialOpen);
  /** A table this editor dropped itself: its disappearance needs no notice. */
  const droppedHereRef = useRef<string | null>(null);

  // Look up schema for a given table name from the listTables result so the
  // backend resolves "public.users" vs "auth.users" unambiguously.
  // A table outside `public` is keyed and labelled `schema.name` (#263), so it
  // never mixes with, or opens, a public table of the same name.
  const sqlKeyOf = (t: { schema: string; name: string }): string =>
    t.schema === 'public' ? t.name : `${t.schema}.${t.name}`;
  const tableRef = (key: string | null): { schema?: string; name: string } | null => {
    if (!key) return null;
    const t = tables.find((x) => sqlKeyOf(x) === key) ?? tables.find((x) => x.name === key && x.schema === 'public');
    return t ? { schema: t.schema, name: t.name } : tableFromKey(key);
  };
  const schemaFor = (key: string | null): string | undefined => tableRef(key)?.schema;
  /** The bare table name the API expects for a sidebar key. */
  const nameOf = (key: string): string => tableRef(key)?.name ?? key;
  const isPublicKey = (key: string): boolean => (schemaFor(key) ?? 'public') === 'public';
  /** Selected sidebar item key (`kind:name`); null = nothing open. */
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  /** SQL table name currently driving the grid — set only for kind 'sql'. */
  const [selected, setSelected] = useState<string | null>(null);
  // The list also loads from live events and after dialogs; it must see what is open now, not
  // what was open when the call began.
  const selectedKeyRef = useRef<string | null>(null);
  selectedKeyRef.current = selectedKey;
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  /** Only the answer to the newest request is shown: a late one may belong to another table. */
  const rowsRequestRef = useRef(0);
  const columnsRequestRef = useRef(0);
  const restoredForRef = useRef<string | null>(null);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [data, setData] = useState<TableRows | null>(null);
  const dataRef = useRef<TableRows | null>(null);
  dataRef.current = data;
  const [loading, setLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);
  const [page, setPage] = useState(1);
  // Rows per page: 50 by default, any size up to the project's "Data editor page size" setting (#589).
  const { project: projectForPageSize } = useProject();
  const pageSizeCap = projectForPageSize?.maxRowsPerTable ?? 1000;
  const [pageSizeChoice, setPageSizeChoice] = useState<number>(() => {
    if (typeof window === 'undefined') return DEFAULT_PAGE_SIZE;
    return Number(readPreference('basefyio_table_editor_page_size')) || DEFAULT_PAGE_SIZE;
  });
  const pageSize = clampPageSize(pageSizeChoice, pageSizeCap);
  const [createOpen, setCreateOpen] = useState(false);
  const [createEntityOpen, setCreateEntityOpen] = useState(false);
  const [vectorsEntity, setVectorsEntity] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameEntityTarget, setRenameEntityTarget] = useState<string | null>(null);
  const [renameEntityValue, setRenameEntityValue] = useState('');
  const [renamingEntity, setRenamingEntity] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [editingCell, setEditingCell] = useState<{ rowIdx: number; field: string } | null>(null);
  const [editValue, setEditValue] = useState('');
  /** Why the open cell was not saved; shown under its input. */
  const [editError, setEditError] = useState<string | null>(null);
  const [addingRow, setAddingRow] = useState(false);
  const [newRow, setNewRow] = useState<Record<string, string>>({});
  const editRef = useRef<HTMLInputElement>(null);
  // Keyboard navigation: one cell of the grid is in the tab order, arrows move it.
  const [activeCell, setActiveCell] = useState<CellPos>({ row: 0, col: 0 });
  const gridRef = useRef<HTMLTableElement>(null);
  /** The cell to give focus back to once an editor closed by keyboard is gone. */
  const focusCellRef = useRef<CellPos | null>(null);

  // ── Sidebar resize ────────────────────────────────────────────
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = readPreference('basefyio_table_editor_sidebar_width');
      if (saved) return Math.max(160, Math.min(480, Number(saved)));
    }
    return 224;
  });
  const isResizing = useRef(false);
  const resizeStartX = useRef(0);
  const resizeStartWidth = useRef(0);

  function handleResizeMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    isResizing.current = true;
    resizeStartX.current = e.clientX;
    resizeStartWidth.current = sidebarWidth;

    function onMouseMove(ev: MouseEvent) {
      if (!isResizing.current) return;
      const delta = ev.clientX - resizeStartX.current;
      const next = Math.max(160, Math.min(480, resizeStartWidth.current + delta));
      setSidebarWidth(next);
    }

    function onMouseUp() {
      isResizing.current = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      setSidebarWidth((w) => {
        savePreference('basefyio_table_editor_sidebar_width', String(w));
        return w;
      });
    }

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [columnPanelOpen, setColumnPanelOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    // Below 1280px the panel lies over the grid, so it starts closed; where
    // there is room for both the saved preference applies.
    if (window.matchMedia('(max-width: 1279px)').matches) return false;
    return readPreference('basefyio_table_editor_column_panel_open') === 'true';
  });

  const [filterText, setFilterText] = useState('');
  // `appliedFilter` is the debounced version of `filterText` that actually
  // hits the API. Decoupling these lets the user type without firing a query
  // on every keystroke — we only refetch ~350ms after they stop typing, and
  // a server-side search runs across ALL rows (not just the current page).
  const [appliedFilter, setAppliedFilter] = useState('');
  // Sort state for the active table. `sortBy` is the column name (null for no
  // sort = DB-native order); clicking a column cycles asc → desc → off.
  // Sorting happens server-side so it covers the full table, not just the
  // current page.
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [tableSearch, setTableSearch] = useState('');
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());

  useEffect(() => {
    const handle = setTimeout(() => setAppliedFilter(filterText.trim()), 350);
    return () => clearTimeout(handle);
  }, [filterText]);

  const pkColumns = columns.filter((c) => c.isPrimary).map((c) => c.name);
  const tableSearchLower = tableSearch.trim().toLowerCase();

  // Single sidebar list mixing SQL tables, NoSQL collections, and Data Engine
  // entities — each item labeled with its kind so the user always knows what
  // they are looking at. Filterable by kind via the chips above the list.
  type SidebarItem = { kind: DataKind; name: string; label: string; count: number | null };
  const sidebarItems: SidebarItem[] = [
    // A collection is stored as a table in the nosql schema; it is listed once, as a collection.
    ...tables.filter((t) => t.schema !== 'nosql').map((t) => ({
      kind: 'sql' as const, name: sqlKeyOf(t), label: sqlKeyOf(t), count: t.rowCount as number | null,
    })),
    ...collections.map((c) => ({
      kind: 'nosql' as const, name: c.name, label: c.name, count: c.documentCount as number | null,
    })),
    ...entities.map((e) => ({
      kind: 'entity' as const, name: e.logicalName, label: e.logicalName, count: e.documentCount ?? null,
    })),
  ].sort((a, b) => a.label.localeCompare(b.label));
  const filteredItems = sidebarItems.filter(
    (i) =>
      (kindFilter === 'all' || i.kind === kindFilter) &&
      (tableSearchLower.length === 0 || i.label.toLowerCase().includes(tableSearchLower)),
  );

  // Chip counts follow the search box, so they always add up to what the list shows.
  const searched = sidebarItems.filter(
    (i) => tableSearchLower.length === 0 || i.label.toLowerCase().includes(tableSearchLower),
  );
  const KIND_CHIPS: { value: 'all' | DataKind; label: string; count: number }[] = [
    { value: 'all', label: t('list.all'), count: searched.length },
    { value: 'sql', label: 'SQL', count: searched.filter((i) => i.kind === 'sql').length },
    { value: 'nosql', label: 'JSON', count: searched.filter((i) => i.kind === 'nosql').length },
    { value: 'entity', label: t('list.entities'), count: searched.filter((i) => i.kind === 'entity').length },
  ];

  /**
   * localStorage key for the per-project Table Editor state (active table +
   * open tabs). Keyed by projectId so opening Project A then switching to
   * Project B doesn't bleed each other's tabs together.
   */
  const stateStorageKey = `basefyio_table_editor_state_${projectId}`;

  useEffect(() => {
    loadTables();
  }, [projectId]);

  // The table list failed to load (#148): show that, not "no tables", and try
  // again by itself when the browser is back online.
  const [tablesError, setTablesError] = useState<{ failure: unknown } | null>(null);
  useEffect(() => {
    if (!tablesError) return;
    const retry = () => void loadTables();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [tablesError]);

  useEffect(() => {
    if (editRef.current) editRef.current.focus();
  }, [editingCell]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Opening it over the grid must not become the preference of a wide screen.
    if (window.matchMedia('(max-width: 1279px)').matches) return;
    savePreference('basefyio_table_editor_column_panel_open', columnPanelOpen ? 'true' : 'false');
  }, [columnPanelOpen]);

  // Persist active item + tab strip whenever they change. Skip the initial
  // "empty" state — writing `{selected: null, openTabs: []}` before tables
  // have loaded would wipe out a perfectly good saved state on every refresh.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!selectedKey && openTabs.length === 0) return;
    try {
      savePreference(
        stateStorageKey,
        JSON.stringify({ selected: selectedKey, openTabs }),
      );
    } catch {
      // localStorage can throw in private mode or when quota is exceeded.
      // Persistence is best-effort; refreshes just won't remember.
    }
  }, [selectedKey, openTabs, stateStorageKey]);

  // SQL that changed data or schema in any tab reloads the list and the rows too (#149).
  // Quiet: swapping the grid for a spinner would drop keyboard focus to the page body (#373).
  useLiveProjectRefresh(projectId, ['table.', 'sql.changed'], () => {
    void loadTables({ quiet: true });
    // A cell that is being edited keeps what the person typed: the rows reload once the editor closes.
    if (editingCellRef.current) {
      reloadAfterEditRef.current = true;
      return;
    }
    void reloadRows({ quiet: true });
  });

  async function loadTables({ quiet = false } = {}) {
    if (!quiet) setLoading(true);
    try {
      // Collections (nosql schema in the project DB) and Data Engine entities
      // each degrade to [] on failure — neither may break the SQL table list.
      const [result, colls, ents] = await Promise.all([
        api.projects.tables(projectId),
        api.projects.listCollections(projectId).catch(() => [] as CollectionInfo[]),
        api.projects.listEntityDefinitions(projectId, { withCounts: true }).catch(() => [] as EntityDefinitionInfo[]),
      ]);
      setTables(result);
      setCollections(colls);
      setEntities(ents);
      setTablesError(null);

      // An item key is valid only if its backing object still exists.
      const normalize = (key: string) => {
        const { kind, name } = parseKey(key);
        return keyOf(kind, name);
      };
      const validKey = (key: string): boolean => {
        const { kind, name } = parseKey(key);
        // SQL keys are schema-qualified outside public (#263).
        if (kind === 'sql') return result.some((t) => sqlKeyOf(t) === name);
        if (kind === 'nosql') return colls.some((c) => c.name === name);
        return ents.some((e) => e.logicalName === name);
      };

      // Try to restore from localStorage on first load. Legacy entries are
      // bare table names — parseKey treats those as SQL. Stale entries get
      // filtered out so we don't try to open a phantom.
      let restoredSelected: string | null = null;
      let restoredTabs: string[] = [];
      if (typeof window !== 'undefined') {
        try {
          const raw = readPreference(stateStorageKey);
          if (raw) {
            const parsed = JSON.parse(raw) as {
              selected?: string | null;
              openTabs?: string[];
            };
            if (Array.isArray(parsed.openTabs)) {
              restoredTabs = parsed.openTabs.map(normalize).filter(validKey);
            }
            if (typeof parsed.selected === 'string' && validKey(normalize(parsed.selected))) {
              restoredSelected = normalize(parsed.selected);
            }
          }
        } catch {
          // Corrupt JSON — drop and start fresh.
        }
      }

      // A deep link (?open=kind:name) wins over restored state, once.
      const deepLinkRaw = initialOpenRef.current;
      initialOpenRef.current = null;
      const deepLinkKey =
        deepLinkRaw && validKey(normalize(deepLinkRaw)) ? normalize(deepLinkRaw) : null;

      // Only the first load of a project restores. Later ones keep what this tab shows: the stored
      // state is shared, and another browser tab may have a different table open.
      const firstLoad = restoredForRef.current !== projectId;
      restoredForRef.current = projectId;
      const current = firstLoad ? null : selectedKeyRef.current;

      if (firstLoad && restoredTabs.length > 0) {
        setOpenTabs(restoredTabs);
      } else {
        setOpenTabs((prev) => prev.map(normalize).filter(validKey));
      }

      // Prefer a public table to open first; platform tables (storage.buckets, auth.users) are not opened unasked.
      const firstSql = defaultTable(result);
      const firstAvailable =
        firstSql
          ? keyOf('sql', sqlKeyOf(firstSql))
          : colls.length > 0
            ? keyOf('nosql', colls[0].name)
            : ents.length > 0
              ? keyOf('entity', ents[0].logicalName)
              : null;

      // The open table was dropped elsewhere (SQL editor, another tab): say so
      // instead of silently switching to another table (#149).
      if (current && !validKey(current) && droppedHereRef.current !== current) {
        toast.message(t('list.gone', { name: parseKey(current).name }));
      }
      const target = itemToOpen({
        deepLink: deepLinkKey,
        current: current && validKey(current) ? current : null,
        remembered: restoredSelected,
        first: firstAvailable,
      });

      if (target) {
        // Re-selecting the open table would reset its page, filter and sort, and
        // leave the grid showing one page while the state says another.
        if (target !== current || (!selectedRef.current && parseKey(target).kind === 'sql')) openItem(target);
      } else {
        setSelectedKey(null);
        setSelected(null);
        setOpenTabs([]);
        setColumns([]);
        setData(null);
      }
    } catch (err: any) {
      setTablesError({ failure: err });
    } finally {
      setLoading(false);
    }
  }

  function openItem(key: string) {
    setOpenTabs((prev) => (prev.includes(key) ? prev : [...prev, key]));
    selectItem(key);
  }

  function openTable(name: string) {
    openItem(keyOf('sql', name));
  }

  function selectItem(key: string) {
    const { kind, name } = parseKey(key);
    setSelectedKey(key);
    if (kind === 'sql') {
      void selectTable(name);
    } else {
      // Non-SQL items render their own panel; clear the SQL grid state so
      // the SQL rows effect stays dormant (it bails when `selected` is null).
      setSelected(null);
      rowsRequestRef.current++;
      columnsRequestRef.current++;
      setColumns([]);
      setData(null);
      setEditingCell(null);
      setAddingRow(false);
      setSelectedRows(new Set());
    }
  }

  function closeTab(key: string) {
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t !== key);
      if (selectedKey === key) {
        const fallback = next[next.length - 1] ?? null;
        if (fallback) {
          selectItem(fallback);
        } else {
          setSelectedKey(null);
          setSelected(null);
          setColumns([]);
          setData(null);
          setEditingCell(null);
          setAddingRow(false);
          setSelectedRows(new Set());
        }
      }
      return next;
    });
  }

  async function selectTable(name: string) {
    setSelected(name);
    setPage(1);
    setEditingCell(null);
    setAddingRow(false);
    setFilterText('');
    setAppliedFilter('');
    setSortBy(null);
    setSortDir('asc');
    setSelectedRows(new Set());

    // Only load columns here — rows are fetched by the `[appliedFilter, selected]`
    // effect below, which is the single source of truth for the data set.
    // Loading both here would cause a redundant fetch when the effect fires.
    // The columns say which key a row is saved and deleted by, so those of the previous table go at once.
    if (name !== selectedRef.current) setColumns([]);
    const request = ++columnsRequestRef.current;
    try {
      const cols = await api.projects.columns(projectId, nameOf(name), schemaFor(name));
      if (request === columnsRequestRef.current) setColumns(cols);
    } catch (err: any) {
      if (request === columnsRequestRef.current) toast.error(errorText(err, tErrors));
    }
  }

  // Row-level security state of the open table. Left out when it cannot be read.
  const [rlsTables, setRlsTables] = useState<RlsPolicyTable[]>([]);
  const [rlsReload, setRlsReload] = useState(0);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    api.projects
      .dbPolicies(projectId)
      .then((o) => { if (!cancelled) setRlsTables(o.tables); })
      .catch(() => { if (!cancelled) setRlsTables([]); });
    return () => {
      cancelled = true;
    };
  }, [projectId, selected, rlsReload]);
  const policiesHref = `/dashboard/projects/${projectId}/database?tab=policies`;
  const [enablingRls, setEnablingRls] = useState(false);
  async function enableRls(table: RlsPolicyTable) {
    const banner = rlsOffBanner(table, tRls);
    const ok = await confirmDialog({
      title: t('rls.confirmTitle', { name: table.name }),
      description: banner?.confirm ?? '',
      confirmText: t('rls.enable'),
    });
    if (!ok) return;
    setEnablingRls(true);
    try {
      await api.projects.dbSetRls(projectId, { table: table.name, enabled: true });
      toast.success(tRls('done.enabled', { table: table.name }));
      setRlsReload((n) => n + 1);
    } catch (err: any) {
      toast.error(failure(err));
    } finally {
      setEnablingRls(false);
    }
  }

  /**
   * Loads one page of the open table, and its columns when asked. An answer that is no longer the
   * newest (another table, page or filter was chosen meanwhile) is dropped, its error too.
   */
  async function fetchRows(p: number, { quiet = false, withColumns = false } = {}) {
    // Called by a dialog or a delete that ended after another table was opened: that one is loaded already.
    if (!selected || selected !== selectedRef.current) return;
    const table = selected;
    const request = ++rowsRequestRef.current;
    if (withColumns) columnsRequestRef.current++;
    if (!quiet) setDataLoading(true);
    try {
      const [rows, cols] = await Promise.all([
        api.projects.rows(projectId, nameOf(table), p, pageSize, schemaFor(table), appliedFilter, sortBy ?? undefined, sortDir),
        withColumns ? api.projects.columns(projectId, nameOf(table), schemaFor(table)) : null,
      ]);
      if (request !== rowsRequestRef.current) return;
      const back = rows.totalIsApprox ? null : lastFilledPage(p - 1, rows.rows.length, rows.total, rows.limit);
      if (back !== null) {
        // The last row of the last page was deleted.
        setPage(back + 1);
        void fetchRows(back + 1, { withColumns });
        return;
      }
      if (cols) setColumns(cols);
      const before = dataRef.current?.rows ?? [];
      setSelectedRows((prev) => (prev.size ? followSelection(prev, before, rows.rows, getRowMatch) : prev));
      setData(rows);
      if (!appliedFilter) syncSidebarCount(table, rows.total);
    } catch (err: any) {
      if (request === rowsRequestRef.current) toast.error(errorText(err, tErrors));
    } finally {
      // The newest request ends the spinner, whichever of them started it.
      if (request === rowsRequestRef.current) setDataLoading(false);
    }
  }

  async function reloadTableData() {
    if (!selected) return;
    setRlsReload((n) => n + 1);
    await fetchRows(page, { withColumns: true });
  }

  /** Update the cached table list with the exact row count we just observed. */
  function syncSidebarCount(name: string, total: number) {
    setTables((prev) =>
      prev.map((t) => (sqlKeyOf(t) === name ? { ...t, rowCount: total } : t)),
    );
  }

  // When the debounced filter changes (or the user opens a different table),
  // reset to page 1 and refetch with the new search term. This is the single
  // place that handles rows fetching when the filter changes; everything else
  // delegates to it.
  useEffect(() => {
    if (!selected) return;
    setSelectedRows(new Set());
    setEditingCell(null);
    setPage(1);
    void fetchRows(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedFilter, selected, sortBy, sortDir, pageSize]);

  const editingCellRef = useRef<{ rowIdx: number; field: string } | null>(null);
  const reloadAfterEditRef = useRef(false);
  useEffect(() => {
    editingCellRef.current = editingCell;
    if (!editingCell && reloadAfterEditRef.current) {
      reloadAfterEditRef.current = false;
      void reloadRows({ quiet: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingCell]);

  useEffect(() => {
    const target = focusCellRef.current;
    if (!target || editingCell || dataLoading) return;
    focusCellRef.current = null;
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${target.row}:${target.col}"]`)?.focus();
  }, [editingCell, dataLoading, data]);

  /** `quiet` keeps the grid on screen while the rows reload, so focus stays on its cell. */
  async function reloadRows({ quiet = false } = {}) {
    await fetchRows(page, { quiet });
  }

  async function loadPage(p: number) {
    if (!selected) return;
    setPage(p);
    setEditingCell(null);
    setSelectedRows(new Set());
    await fetchRows(p);
  }

  async function handleDropTable(name: string, rowCount: number | null = null) {
    const description = rowCount && rowCount > 0
      ? t('dropTable.descriptionRows', { name, count: rowCount })
      : t('dropTable.description', { name });
    if (!(await confirmDialog({ title: t('dropTable.title'), description, confirmText: t('dropTable.title'), destructive: true, requireText: rowCount != null && rowCount >= 100 ? name : undefined }))) return;
    try {
      await api.projects.dropTable(projectId, name);
      droppedHereRef.current = keyOf('sql', name);
      toast.success(t('dropTable.done', { name }));
      setOpenTabs((prev) => prev.filter((t) => t !== keyOf('sql', name)));
      if (selected === name) {
        setSelected(null);
        setSelectedKey(null);
      }
      loadTables();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleDropCollection(name: string) {
    if (!(await confirmDialog({ title: t('dropCollection.title'), description: t('dropCollection.description', { name }), confirmText: t('dropCollection.title'), destructive: true }))) return;
    try {
      await api.projects.dropCollection(projectId, name);
      toast.success(t('dropCollection.done', { name }));
      const key = keyOf('nosql', name);
      droppedHereRef.current = key;
      setOpenTabs((prev) => prev.filter((t) => t !== key));
      if (selectedKey === key) setSelectedKey(null);
      loadTables();
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    }
  }

  async function handleDeleteEntity(name: string) {
    const entity = entities.find((e) => e.logicalName === name);
    if (!(await deleteEntityWithConfirm(projectId, name, tEntity, tErrors, entity?.displayName))) return;
    // Deleted here: the reload must not report it as dropped elsewhere (#175).
    const key = keyOf('entity', name);
    droppedHereRef.current = key;
    closeTab(key);
    void loadTables();
  }

  function getPkWhere(row: Record<string, unknown>): Record<string, unknown> {
    if (pkColumns.length) {
      const where: Record<string, unknown> = {};
      for (const pk of pkColumns) where[pk] = row[pk];
      return where;
    }
    // No primary key → identify the row by its physical id (ctid), carried in
    // the row data as _bf_ctid, so edit/delete work on legacy PK-less tables.
    if (row._bf_ctid != null) return { _bf_ctid: row._bf_ctid };
    return {};
  }

  // Row identifier for update/delete. Primary key if present, else the physical
  // row id (ctid), else a scalar-column match as a last resort.
  function getRowMatch(row: Record<string, unknown>): Record<string, unknown> {
    if (pkColumns.length) return getPkWhere(row);
    if (row._bf_ctid != null) return { _bf_ctid: row._bf_ctid };
    const where: Record<string, unknown> = {};
    for (const col of columns) {
      const v = row[col.name];
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
        where[col.name] = v;
      }
    }
    return where;
  }

  function startEdit(rowIdx: number, field: string) {
    if (pkColumns.includes(field)) return;
    if (columns.find((c) => c.name === field)?.isGenerated) {
      toast.info(t('cell.generated', { name: field }));
      return;
    }
    const val = data?.rows[rowIdx]?.[field];
    setEditError(null);
    setEditingCell({ rowIdx, field });
    setEditValue(val === null ? '' : typeof val === "object" ? JSON.stringify(val) : String(val));
  }

  async function commitEdit() {
    if (!editingCell || !selected || !data) return;
    const row = data.rows[editingCell.rowIdx];
    if (!row) return;

    const pkWhere = getPkWhere(row);
    if (!Object.keys(pkWhere).length) {
      toast.error(t('cell.noPrimaryKey'));
      setEditingCell(null);
      return;
    }

    const oldVal = row[editingCell.field];
    const newVal = editValue === '' ? null : editValue;
    const colInfo = columns.find((c) => c.name === editingCell.field);
    if (colInfo) {
      const bad = cellTypeError(colInfo.type, editValue);
      if (bad) {
        const message = t(`cell.${bad}`, { name: colInfo.name, type: colInfo.type });
        setEditError(message);
        toast.error(message);
        return;
      }
      if (newVal === null && !colInfo.nullable) {
        const message = t('cell.notNull', { name: colInfo.name });
        setEditError(message);
        toast.error(message);
        return;
      }
    }
    const cmp = (v: unknown) => (v !== null && typeof v === "object" ? JSON.stringify(v) : String(v ?? ""));
    if (cmp(oldVal) === cmp(newVal)) {
      setEditingCell(null);
      return;
    }

    // Send what this editor last saw so the server can refuse to overwrite someone else's edit. Only
    // columns whose text form is stable are compared (not timestamps or JSON, which re-format).
    const baseType = String(colInfo?.type ?? '').toLowerCase();
    const comparable = /^(text|character|varchar|int|bigint|smallint|numeric|boolean|uuid|serial)/.test(baseType);
    const expected = comparable ? { [editingCell.field]: oldVal === undefined ? null : oldVal } : undefined;

    try {
      await api.projects.updateRow(projectId, nameOf(selected), pkWhere, {
        [editingCell.field]: newVal,
      }, schemaFor(selected), expected);
      toast.success(t('cell.updated'));
      // Show the saved value at once: an edit made before the reload must not start from the old one.
      const { rowIdx, field } = editingCell;
      setData((d) => d && { ...d, rows: d.rows.map((r, i) => (i === rowIdx ? { ...r, [field]: newVal } : r)) });
      setEditingCell(null);
      void reloadRows({ quiet: true });
    } catch (err: any) {
      const message = rowFailure(err, editingCell.field);
      setEditError(message);
      toast.error(message);
      if (/changed by someone else/i.test(String(err?.message))) {
        // Show the other person's value; the typed text stays in the editor so it is not lost.
        void reloadRows();
      } else if (/row not found/i.test(String(err?.message))) {
        // Deleted by someone else meanwhile: close the editor and drop the phantom row and its count.
        setEditingCell(null);
        void reloadRows();
        void loadTables();
      }
    }
  }

  function cancelEdit() {
    setEditingCell(null);
  }

  function handleEditKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    if (editingCell && data) {
      focusCellRef.current = { row: editingCell.rowIdx, col: data.fields.findIndex((f) => f.name === editingCell.field) };
    }
    if (e.key === 'Enter') commitEdit();
    else cancelEdit();
  }

  function handleCellKeyDown(e: React.KeyboardEvent, pos: CellPos, field: string) {
    if (e.altKey || e.shiftKey || !data) return;
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      startEdit(pos.row, field);
      return;
    }
    const next = nextCell(e.key, pos, data.rows.length, data.fields.length, e.ctrlKey || e.metaKey);
    if (!next) return;
    e.preventDefault();
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${next.row}:${next.col}"]`)?.focus();
  }

  function startAddRow() {
    const defaults: Record<string, string> = {};
    for (const col of columns) {
      defaults[col.name] = '';
    }
    setNewRow(defaults);
    setAddingRow(true);
  }

  async function commitNewRow() {
    if (!selected) return;
    const payload: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const col of columns) {
      if (col.isGenerated) continue; // database-generated (identity ALWAYS / generated column): never sent
      const val = newRow[col.name];
      if (val === undefined || val === '') {
        if (!col.nullable && !col.defaultValue && !col.isIdentity) missing.push(col.name);
        continue;
      }
      const bad = cellTypeError(col.type, val);
      if (bad) {
        toast.error(t(`cell.${bad}`, { name: col.name, type: col.type }));
        return;
      }
      payload[col.name] = val === 'NULL' ? null : val;
    }
    if (missing.length > 0) {
      toast.error(t('insert.missing', { columns: missing.join(', ') }));
      return;
    }
    if (Object.keys(payload).length === 0) {
      toast.error(t('insert.empty'));
      return;
    }

    try {
      await api.projects.insertRow(projectId, nameOf(selected), payload, schemaFor(selected));
      toast.success(t('insert.done'));
      setAddingRow(false);
      setNewRow({});
      reloadRows();
      loadTables();
    } catch (err: any) {
      toast.error(rowFailure(err));
    }
  }

  async function handleDeleteRow(row: Record<string, unknown>) {
    if (!selected) return;
    const pkWhere = getRowMatch(row);
    if (!Object.keys(pkWhere).length) {
      toast.error(t('deleteRow.unidentified'));
      return;
    }
    const rowLabel = Object.entries(pkWhere)
      .filter(([k]) => k !== '_bf_ctid')
      .map(([k, v]) => `${k} = ${v === null ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(', ');
    const readableKey = ['title', 'name', 'label', 'email', 'username', 'slug'].find(
      (k) => typeof row[k] === 'string' && (row[k] as string).trim() !== '',
    );
    const table = nameOf(selected);
    const description = !rowLabel
      ? t('deleteRow.description', { table })
      : readableKey
        ? t('deleteRow.descriptionNamed', { row: rowLabel, name: String(row[readableKey]).slice(0, 60), table })
        : t('deleteRow.descriptionWhere', { row: rowLabel, table });
    if (
      !(await confirmDialog({
        title: t('deleteRow.title'),
        description,
        confirmText: t('deleteRow.confirm'),
        destructive: true,
      }))
    ) return;

    try {
      await api.projects.deleteRow(projectId, nameOf(selected), pkWhere, schemaFor(selected));
      toast.success(t('deleteRow.done'));
      reloadRows();
      loadTables();
    } catch (err: any) {
      toast.error(rowFailure(err));
      // Someone else already deleted it: drop the stale row from the grid and the counter.
      if (/not found/i.test(String(err?.message))) {
        reloadRows();
        loadTables();
      }
    }
  }

  function toggleRowSelect(idx: number) {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      next.has(idx) ? next.delete(idx) : next.add(idx);
      return next;
    });
  }

  function toggleSelectAllRows() {
    if (!filteredRows) return;
    if (selectedRows.size === filteredRows.length) {
      setSelectedRows(new Set());
    } else {
      setSelectedRows(new Set(filteredRows.map((_, i) => i)));
    }
  }

  async function handleDeleteSelectedRows() {
    if (!selected || !filteredRows || selectedRows.size === 0) return;
    if (!(await confirmDialog({ title: t('deleteRows.title'), description: t('deleteRows.description', { count: selectedRows.size }), destructive: true }))) return;

    const rows = Array.from(selectedRows, (idx) => filteredRows[idx]).filter(Boolean);
    const { deleted, failed, reason } = await deleteEach(rows, (row) =>
      api.projects.deleteRow(projectId, nameOf(selected), getRowMatch(row), schemaFor(selected)),
    );

    if (failed > 0) {
      const why = rowFailure(reason);
      toast.error(
        deleted > 0
          ? t('deleteRows.failedSome', { failed, deleted: String(deleted), reason: why })
          : t('deleteRows.failed', { failed, reason: why }),
      );
    } else {
      toast.success(t('deleteRows.done', { count: deleted }));
    }
    setSelectedRows(new Set());
    reloadRows();
    loadTables();
  }

  /**
   * Cycle sort state for a column: off → asc → desc → off.
   * Triggers a fresh fetch via the existing useEffect on [sortBy, sortDir].
   */
  function toggleSort(colName: string) {
    if (sortBy !== colName) {
      setSortBy(colName);
      setSortDir('asc');
      return;
    }
    if (sortDir === 'asc') {
      setSortDir('desc');
      return;
    }
    setSortBy(null);
    setSortDir('asc');
  }

  // Server already filtered by `appliedFilter`, so we just pass through.
  // The variable is kept named `filteredRows` because lots of JSX below
  // references it; renaming would touch many lines for no gain.
  const filteredRows = data?.rows;

  const tabCell = clampCell(activeCell, data?.rows.length ?? 0, data?.fields?.length ?? 0);
  const typeOf = (name: string) => {
    const col = columns.find((c) => c.name === name);
    return (col?.type === 'USER-DEFINED' && col.udtName ? col.udtName : col?.type) ?? '';
  };
  const columnWidths = (data?.fields ?? []).map((f) => columnWidth(f.name, typeOf(f.name)));
  // Checkbox, row number and actions columns plus the data columns.
  const gridWidth = columnWidths.reduce((sum, w) => sum + w, 40 + 56 + 44);
  const selectedRls = selected && isPublicKey(selected) ? rlsTables.find((t) => t.name === nameOf(selected)) : undefined;

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  function saveBlob(content: string, type: string, filename: string) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Export every row that matches the current filter and sort (capped), not just the page on screen. */
  async function exportTable(format: 'csv' | 'json') {
    if (!selected || exporting) return;
    setExporting(true);
    const toastId = toast.loading(t('export.running', { name: selected }));
    try {
      const { rows: all, fields: names, truncated } = await collectTableRows((p) =>
        api.projects.rows(projectId, nameOf(selected), p, 1000, schemaFor(selected), appliedFilter, sortBy ?? undefined, sortDir),
      );
      const rows = all.map((r) => Object.fromEntries(names.map((n) => [n, r[n] ?? null])));
      if (format === 'json') {
        saveBlob(JSON.stringify(rows, null, 2), 'application/json', `${selected}.json`);
      } else {
        // csvCell also neutralises formula cells (#586).
        const lines = [names.map(csvCell).join(','), ...rows.map((r) => names.map((n) => csvCell(r[n])).join(','))];
        saveBlob('\uFEFF' + lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8', `${selected}.csv`);
      }
      toast.success(
        truncated
          ? t('export.truncated', { count: TABLE_EXPORT_MAX, name: selected })
          : t('export.done', { count: rows.length, name: selected }),
        { id: toastId },
      );
    } catch (err: any) {
      toast.error(errorText(err, tErrors), { id: toastId });
    } finally {
      setExporting(false);
    }
  }

  async function handleRenameTable() {
    if (!renameTarget) return;
    const next = renameValue.trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(next)) {
      toast.error(t('renameTable.nameRule'));
      return;
    }
    if (next.length > 63) {
      toast.error(t('renameTable.tooLong', { max: '63' }));
      return;
    }
    if (next !== renameTarget && tables.some((t) => t.name.toLowerCase() === next.toLowerCase())) {
      toast.error(t('renameTable.taken', { name: next }));
      return;
    }
    if (next === renameTarget) {
      setRenameTarget(null);
      return;
    }
    setRenaming(true);
    try {
      await api.projects.renameTable(projectId, renameTarget, next);
      toast.success(t('renameTable.done', { from: renameTarget, to: next }));
      const oldKey = keyOf('sql', renameTarget);
      const newKey = keyOf('sql', next);
      const wasSelected = selectedKey === oldKey;
      setTables((prev) => prev.map((t) => (t.name === renameTarget ? { ...t, name: next } : t)));
      setOpenTabs((prev) => prev.map((k) => (k === oldKey ? newKey : k)));
      if (wasSelected) {
        setSelectedKey(newKey);
        void selectTable(next);
      }
      setRenameTarget(null);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setRenaming(false);
    }
  }

  async function handleRenameEntity() {
    if (!renameEntityTarget) return;
    const from = renameEntityTarget;
    const next = renameEntityValue.trim();
    if (!next) {
      toast.error(t('renameEntity.required'));
      return;
    }
    if (next.length > 100) {
      toast.error(t('renameEntity.tooLong', { max: '100' }));
      return;
    }
    if (next === from) {
      setRenameEntityTarget(null);
      return;
    }
    if (entities.some((e) => e.logicalName === next)) {
      toast.error(t('renameEntity.taken', { name: next }));
      return;
    }
    setRenamingEntity(true);
    try {
      const renamed = await api.projects.renameEntityDefinition(projectId, from, next);
      const logicalName = renamed?.logicalName ?? next;
      toast.success(t('renameEntity.done', { from, to: logicalName }));
      const oldKey = keyOf('entity', from);
      const newKey = keyOf('entity', logicalName);
      setEntities((prev) => prev.map((e) => (e.logicalName === from ? { ...e, logicalName } : e)));
      setOpenTabs((prev) => prev.map((k) => (k === oldKey ? newKey : k)));
      setSelectedKey((prev) => (prev === oldKey ? newKey : prev));
      setRenameEntityTarget(null);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setRenamingEntity(false);
    }
  }

  function downloadCsvTemplate() {
    if (!columns.length || !selected) return;
    // Header plus one example row so the expected format of every column is visible.
    const example = (type: string) => {
      const t = type.toLowerCase();
      if (/bool/.test(t)) return 'true';
      if (/int|serial/.test(t)) return '1';
      if (/numeric|decimal|real|double|float|money/.test(t)) return '1234.56';
      if (/timestamp/.test(t)) return '2026-12-31 10:00:00+00';
      if (/date/.test(t)) return '2026-12-31';
      if (/time/.test(t)) return '10:00:00';
      if (/uuid/.test(t)) return '00000000-0000-0000-0000-000000000000';
      if (/json/.test(t)) return '"{""key"":""value""}"';
      return 'example';
    };
    const csv = columns.map((c) => c.name).join(',') + '\n' + columns.map((c) => example(c.type)).join(',') + '\n';
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected}_template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const selParsed = selectedKey ? parseKey(selectedKey) : null;
  const selKind = selParsed?.kind ?? null;
  const selName = selParsed?.name ?? null;

  return (
    <div className="flex flex-col h-full" data-tour="project-tables-root">
      {tables.length === 0 && collections.length === 0 && entities.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed" data-tour="project-tables-empty">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><Table2 className="h-6 w-6" /></span>
          <p className="font-medium">{t('start.title')}</p>
          <p className="mb-4 text-sm text-muted-foreground">
            {t('start.description')}
          </p>
          <Button onPointerEnter={() => CreateTableDialog.preload(locale)} onClick={() => setCreateOpen(true)} data-tour="project-tables-create-first">
            <Plus className="mr-2 h-4 w-4" />
            {t('start.create')}
          </Button>
        </div>
      ) : (
        <div
          // On a phone the list, the tabs and the toolbar fill the screen: the page scrolls, so rows stay in sight.
          className="flex flex-1 min-h-[52rem] flex-col gap-0 overflow-hidden rounded-lg border md:min-h-0 md:flex-row"
        >
          {/* Sidebar: table list */}
          <div
            className="relative flex max-h-44 w-full shrink-0 flex-col border-b bg-muted/30 md:max-h-none md:w-[var(--table-sidebar-width)] md:border-b-0 md:border-r"
            style={{ ['--table-sidebar-width' as string]: `${sidebarWidth}px` }}
          >
            <div className="sticky top-0 z-10 shrink-0 border-b bg-muted/40 p-2" data-tour="project-tables-find">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  placeholder={t('list.searchPlaceholder')}
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  className="h-9 bg-background pl-8 pr-8 text-sm max-md:h-11"
                  aria-label={t('list.search')}
                />
                {tableSearch.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTableSearch('')}
                    className="absolute right-0 top-1/2 flex h-6 w-6 max-md:h-11 max-md:w-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={t('list.clearSearch')}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {/* Kind filter chips */}
              <div className="mt-2 flex flex-wrap gap-1" role="radiogroup" aria-label={t('list.filter')}>
                {KIND_CHIPS.map((chip) => (
                  <button
                    key={chip.value}
                    type="button"
                    role="radio"
                    aria-checked={kindFilter === chip.value}
                    onClick={() => setKindFilter(chip.value)}
                    className={cn(
                      'rounded-xs border px-2 py-0.5 text-xs font-medium transition-colors max-md:min-h-11',
                      kindFilter === chip.value
                        ? 'border-primary/40 bg-selected text-primary'
                        : 'border-transparent bg-background/70 text-muted-foreground hover:bg-accent',
                    )}
                  >
                    {chip.label}
                    <span className="ml-1 opacity-60">{chip.count}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-1 space-y-0.5">
              {tablesError ? (
                <div role="alert" className="space-y-2 px-3 py-6">
                  <p className="text-xs text-danger-text">{failure(tablesError.failure, t('list.loadFailed'))}</p>
                  <p className="text-xs text-muted-foreground">{t('list.loadFailedHint')}</p>
                  <Button size="sm" variant="outline" onClick={() => void loadTables()}>
                    {t('list.retry')}
                  </Button>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="px-3 py-6">
                  <p className="text-xs text-muted-foreground">
                    {tableSearchLower.length > 0
                      ? t('list.noMatch', { search: tableSearch })
                      : t('list.noneOfType')}
                  </p>
                </div>
              ) : (
                filteredItems.map((item, itemIndex) => (
                  <div
                    key={`${item.kind}:${item.name}`}
                    className="group relative"
                    data-tour={itemIndex === 0 ? 'project-tables-list' : undefined}
                  >
                    <button
                      onClick={() => openItem(keyOf(item.kind, item.name))}
                      className={cn(
                        'flex w-full items-center justify-between gap-1.5 rounded-md px-3 py-2 text-sm transition-colors pr-9 max-md:min-h-11',
                        selectedKey === keyOf(item.kind, item.name)
                          ? 'bg-selected font-medium text-primary'
                          : 'text-muted-foreground hover:bg-accent',
                      )}
                    >
                      <span className="flex items-center gap-2 truncate">
                        {item.kind === 'sql' ? (
                          <Table2 className="h-3.5 w-3.5 shrink-0" />
                        ) : item.kind === 'nosql' ? (
                          <Braces className="h-3.5 w-3.5 shrink-0 text-info-text" />
                        ) : (
                          <ScrollText className="h-3.5 w-3.5 shrink-0 text-info-text" />
                        )}
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        <span
                          className={cn(
                            'rounded-xs px-1.5 py-px text-xs font-semibold',
                            item.kind === 'sql'
                              ? 'bg-info-subtle text-info-text'
                              : item.kind === 'nosql'
                                ? 'bg-info-subtle text-info-text'
                                : 'bg-info-subtle text-info-text',
                          )}
                          title={
                            item.kind === 'sql'
                              ? t('list.sqlTable')
                              : item.kind === 'nosql'
                                ? t('list.collection')
                                : t('list.entity')
                          }
                        >
                          {item.kind === 'sql' ? 'SQL' : item.kind === 'nosql' ? 'JSON' : t('list.entityBadge')}
                        </span>
                        {item.count !== null && (
                          <Badge variant="secondary" className="text-xs px-1.5 shrink-0">
                            {formatNumber(item.count)}
                          </Badge>
                        )}
                      </span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-0 top-1/2 -translate-y-1/2 flex h-6 w-6 max-md:h-11 max-md:w-11 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:text-foreground"
                          title={item.kind === 'sql' ? t('menu.table') : item.kind === 'nosql' ? t('menu.collection') : t('menu.entity')}
                          aria-label={t('menu.optionsFor', { name: item.label })}
                        >
                          <MoreVertical className="h-3.5 w-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        {item.kind === 'entity' ? (
                          <>
                            <DropdownMenuItem onClick={() => setVectorsEntity(item.name)}>
                              <Sparkles className="mr-2 h-3.5 w-3.5" />
                              {t('menu.vectors')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => {
                                setRenameEntityTarget(item.name);
                                setRenameEntityValue(item.name);
                              }}
                            >
                              <Pencil className="mr-2 h-3.5 w-3.5" />
                              {t('menu.renameEntity')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onClick={() => void handleDeleteEntity(item.name)}
                            >
                              <Trash2 className="mr-2 h-3.5 w-3.5" />
                              {t('menu.deleteEntity')}
                            </DropdownMenuItem>
                          </>
                        ) : item.kind === 'sql' && !isPublicKey(item.name) ? (
                          // Rename, column edits and drop act on public tables only.
                          <DropdownMenuItem disabled>
                            {t('menu.useSqlEditor')}
                          </DropdownMenuItem>
                        ) : item.kind === 'sql' ? (
                          <>
                            <DropdownMenuItem
                              onClick={() => {
                                openTable(item.name);
                                setColumnPanelOpen(true);
                              }}
                            >
                              <Pencil className="mr-2 h-3.5 w-3.5" />
                              {t('menu.editColumns')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => {
                                setRenameTarget(item.name);
                                setRenameValue(item.name);
                              }}
                            >
                              <Pencil className="mr-2 h-3.5 w-3.5" />
                              {t('menu.renameTable')}
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                              <Link href={`${policiesHref}&table=${encodeURIComponent(nameOf(item.name))}`} prefetch={false}>
                                <Shield className="mr-2 h-3.5 w-3.5" />
                                {t('menu.policies')}
                              </Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onClick={() => handleDropTable(item.name, typeof item.count === 'number' ? item.count : null)}
                            >
                              <Trash2 className="mr-2 h-3.5 w-3.5" />
                              {t('menu.deleteTable')}
                            </DropdownMenuItem>
                          </>
                        ) : (
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={() => handleDropCollection(item.name)}
                          >
                            <Trash2 className="mr-2 h-3.5 w-3.5" />
                            {t('menu.deleteCollection')}
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))
              )}
            </div>

            {/* Drag handle */}
            <div
              onMouseDown={handleResizeMouseDown}
              className="absolute right-0 top-0 z-10 hidden h-full w-1 cursor-col-resize transition-colors hover:bg-primary/40 md:block"
              title={t('list.resize')}
            />
          </div>

          {/* Main content */}
          <div className="flex-1 min-w-0 flex flex-col">
            {selectedKey ? (
              <>
                <div className="flex flex-wrap items-center gap-y-1 border-b bg-muted/30 px-2 py-1.5" data-tour="project-tables-open-tabs">
                  <div className="flex min-w-0 basis-full items-center gap-1 overflow-x-auto md:min-w-[12rem] md:flex-1 md:basis-0">
                    {openTabs.map((tab) => {
                      const active = tab === selectedKey;
                      const { kind: tabKind, name: tabName } = parseKey(tab);
                      return (
                        <div
                          key={tab}
                          onClick={() => selectItem(tab)}
                          className={cn(
                            'inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1 text-xs transition-colors max-md:py-0',
                            active
                              ? 'border-primary/40 bg-selected text-primary'
                              : 'border-transparent bg-background/70 text-muted-foreground hover:bg-accent',
                          )}
                        >
                          {tabKind === 'sql' ? (
                            <Table2 className="h-3 w-3 shrink-0" />
                          ) : tabKind === 'nosql' ? (
                            <Braces className="h-3 w-3 shrink-0 text-info-text" />
                          ) : (
                            <ScrollText className="h-3 w-3 shrink-0 text-info-text" />
                          )}
                          <span className="max-w-[140px] truncate">{tabName}</span>
                          <button
                            type="button"
                            aria-label={t('tabs.close', { name: tabName })}
                            onClick={(e) => {
                              e.stopPropagation();
                              closeTab(tab);
                            }}
                            className="-m-1 rounded p-2 hover:bg-muted max-md:m-0 max-md:-mr-2 max-md:p-4"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 md:ml-2 md:shrink-0">
                    <Button variant="ghost" size="icon" className="h-7 w-7 max-md:h-11 max-md:w-11" onClick={() => { void loadTables(); void reloadTableData(); }} title={t('tabs.refresh')}>
                      <RefreshCw className="h-3.5 w-3.5" />
                    </Button>
                    {selKind === 'sql' && (
                      <>
                        <Button variant="ghost" size="sm" className="h-7 text-xs max-md:h-11" onClick={() => setImportOpen(true)} data-tour="project-tables-import">
                          <ImportIcon className="mr-1.5 h-3.5 w-3.5" />
                          {t('tabs.import')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs max-md:h-11"
                          onPointerEnter={() => DuplicateCleanerDialog.preload(locale)}
                          onClick={() => setDedupeOpen(true)}
                          disabled={!selected || tables.length === 0}
                          title={
                            !selected || tables.length === 0
                              ? t('tabs.dedupeNoTable')
                              : t('tabs.dedupeHint')
                          }
                        >
                          <CopyMinus className="mr-1.5 h-3.5 w-3.5" />
                          {t('tabs.dedupe')}
                        </Button>
                      </>
                    )}
                    <div className="relative">
                      <Button size="sm" className="h-7 text-xs max-md:h-11" onPointerEnter={() => CreateTableDialog.preload(locale)} onClick={() => setCreateOpen(true)} data-tour="project-tables-new">
                        <Plus className="mr-1.5 h-3.5 w-3.5" />
                        {t('tabs.new')}
                      </Button>
                      <button
                        type="button"
                        onClick={() => window.dispatchEvent(new Event('basefyio-open-help'))}
                        className="absolute -right-1.5 -top-1.5 z-10 hidden lg:flex h-4 w-4 items-center justify-center rounded-xs border bg-card text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
                        title={t('tabs.help')}
                      >
                        <CircleHelp className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {selKind === 'nosql' && selName ? (
                  <CollectionDocumentsPanel
                    projectId={projectId}
                    collectionName={selName}
                    onTotalChange={(total) =>
                      setCollections((prev) => prev.map((c) => (c.name === selName ? { ...c, documentCount: total } : c)))
                    }
                  />
                ) : selKind === 'entity' && selName ? (
                  <EntityDocumentsPanel
                    projectId={projectId}
                    entityName={selName}
                    onDeleted={() => {
                      // Deleted here: the reload must not report it as dropped elsewhere (#175).
                      droppedHereRef.current = selectedKey;
                      if (selectedKey) closeTab(selectedKey);
                      void loadTables();
                    }}
                  />
                ) : !selected ? (
                  <div className="flex flex-1 items-center justify-center text-muted-foreground">
                    {t('list.select')}
                  </div>
                ) : (
                <>
                {/* Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-4 py-2 bg-card">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-sm font-semibold truncate">{selected}</span>
                    <Badge variant="secondary" className="text-xs shrink-0">
                      {t(
                        appliedFilter
                          ? data?.totalIsApprox ? 'toolbar.rowsMatchMany' : 'toolbar.rowsMatch'
                          : data?.totalIsApprox ? 'toolbar.rowsMany' : 'toolbar.rows',
                        { count: data?.total ?? 0 },
                      )}
                    </Badge>
                    {selectedRls && (
                      <StatusBadge
                        href={`${policiesHref}&table=${encodeURIComponent(nameOf(selected))}`}
                        title={t('toolbar.openPolicies')}
                        tone={selectedRls.rlsEnabled ? 'success' : 'warning'}
                        icon={Shield}
                        label="RLS"
                        value={selectedRls.rlsEnabled
                          ? t('toolbar.rlsOn', { count: selectedRls.policies.length })
                          : t('toolbar.rlsOff')}
                      />
                    )}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 xl:shrink-0" data-tour="project-tables-grid-toolbar">
                    <Input
                      placeholder={t('toolbar.filterPlaceholder')}
                      aria-label={t('toolbar.filter')}
                      className="h-8 w-full text-xs max-md:h-11 sm:w-48"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="max-md:h-11"
                      onClick={() => setAddColumnOpen(true)}
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      {t('toolbar.column')}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="outline" className="max-md:h-11" disabled={exporting}>
                          <Download className="mr-1.5 h-3.5 w-3.5" />
                          {t('toolbar.export')}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => void exportTable('csv')}>{t('toolbar.exportCsv')}</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => void exportTable('json')}>{t('toolbar.exportJson')}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <Button
                      size="sm"
                      variant="outline"
                      className="max-md:h-11"
                      onClick={startAddRow}
                      disabled={addingRow}
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      {t('toolbar.row')}
                    </Button>
                    <Button aria-label={t('toolbar.reload')}
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 max-md:h-11 max-md:w-11"
                      onClick={reloadTableData}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {selectedRls && rlsOffBanner(selectedRls, tRls) && (
                  <Alert
                    variant="danger"
                    title={rlsOffBanner(selectedRls, tRls)!.title}
                    action={
                      <Button size="sm" variant="outline" disabled={enablingRls} onClick={() => void enableRls(selectedRls)}>
                        {enablingRls ? t('rls.enabling') : t('rls.enable')}
                      </Button>
                    }
                    className="mx-4 mt-2 shrink-0"
                  >
                    {rlsOffBanner(selectedRls, tRls)!.detail}
                  </Alert>
                )}

                {/* Data area + optional column panel */}
                <div className="relative flex min-h-0 flex-1">
                  {/* Table */}
                  <div className="flex-1 min-w-0 flex flex-col">
                    {/* Bulk action bar: outside the scroller, so it neither scrolls away sideways nor covers the column heads. */}
                    {!dataLoading && selectedRows.size > 0 && (
                      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-selected px-4 py-2 max-md:gap-x-2 max-md:px-3">
                        <span className="text-sm font-medium">{t('grid.selected', { count: selectedRows.size })}</span>
                        <Button size="sm" variant="destructive" className="max-md:h-11 max-md:px-3" onClick={handleDeleteSelectedRows}>
                          <Trash2 className="mr-1.5 h-3.5 w-3.5 max-md:hidden" />
                          {t('grid.deleteSelected')}
                        </Button>
                        <Button size="sm" variant="ghost" className="max-md:h-11 max-md:w-11 max-md:px-0" aria-label={t('grid.clear')} onClick={() => setSelectedRows(new Set())}>
                          <X className="h-4 w-4 md:hidden" aria-hidden />
                          <span className="max-md:hidden">{t('grid.clear')}</span>
                        </Button>
                      </div>
                    )}
                    {dataLoading ? (
                      <div className="flex flex-1 items-center justify-center">
                        <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
                      </div>
                    ) : (
                      <div className="flex-1 overflow-auto relative [container-type:inline-size]">
                        <table
                          ref={gridRef}
                          role="grid"
                          aria-label={t('grid.label', { name: selected })}
                          className="table-fixed text-sm"
                          style={{ width: gridWidth, minWidth: '100%' }}
                        >
                          <colgroup>
                            <col style={{ width: 40 }} className="max-md:!w-11" />
                            <col style={{ width: 56 }} />
                            {data?.fields?.map((f, i) => <col key={f.name} style={{ width: columnWidths[i] }} />)}
                            <col style={{ width: 44 }} className={cn(addingRow && 'max-md:!w-[92px]')} />
                          </colgroup>
                          <thead className="sticky top-0 z-10">
                            <tr className="border-b bg-muted/50">
                              <th className="sticky left-0 z-[11] w-10 bg-subtle px-2 py-2 text-center max-md:px-0">
                                {/* The label gives the box a 24 px touch target (WCAG 2.2) without growing the row. */}
                                <label className="-my-1 mx-auto flex h-6 w-6 cursor-pointer items-center justify-center max-md:-my-3 max-md:h-11 max-md:w-11">
                                  <input
                                    type="checkbox"
                                    className="h-3.5 w-3.5 rounded"
                                    checked={!!filteredRows && filteredRows.length > 0 && selectedRows.size === filteredRows.length}
                                    onChange={toggleSelectAllRows}
                                    aria-label={t('grid.selectAll')}
                                  />
                                </label>
                              </th>
                              <th className="w-10 px-2 py-2 text-center text-xs font-medium text-muted-foreground">
                                #
                              </th>
                              {data?.fields?.map((f) => {
                                const col = columns.find((c) => c.name === f.name);
                                return (
                                  <th
                                    key={f.name}
                                    className="group/th overflow-hidden whitespace-nowrap px-3 py-2 text-left text-xs font-medium"
                                  >
                                    <span className="flex items-center gap-1">
                                      {pkColumns.includes(f.name) && (
                                        <Key className="h-3 w-3 text-warning-text" />
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => toggleSort(f.name)}
                                        className={cn(
                                          'inline-flex min-w-0 items-center gap-0.5 overflow-hidden rounded px-0.5 hover:bg-accent transition-colors max-md:-my-2 max-md:min-h-11',
                                          sortBy === f.name && 'text-primary',
                                        )}
                                        title={
                                          sortBy === f.name
                                            ? sortDir === 'asc'
                                              ? t('grid.sortAsc')
                                              : t('grid.sortDesc')
                                            : t('grid.sortNone')
                                        }
                                      >
                                        {f.name}
                                        {sortBy === f.name && (
                                          <span aria-hidden className="text-xs leading-none">
                                            {sortDir === 'asc' ? '↑' : '↓'}
                                          </span>
                                        )}
                                      </button>
                                      <span className="text-xs text-muted-foreground font-normal ml-1">
                                        {col?.type === 'USER-DEFINED' && col.udtName ? col.udtName : col?.type}
                                      </span>
                                      <button
                                        onClick={() => setColumnPanelOpen(true)}
                                        className="ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded max-md:-my-2 max-md:h-11 max-md:w-11 opacity-0 group-hover/th:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity hover:bg-accent"
                                        title={t('grid.editColumns')}
                                      >
                                        <Pencil className="h-3 w-3 text-muted-foreground" />
                                      </button>
                                    </span>
                                  </th>
                                );
                              })}
                              <th className="sticky right-0 z-[11] w-10 bg-subtle px-2 py-2 text-xs font-medium"><span className="sr-only">{t('grid.actions')}</span></th>
                            </tr>
                          </thead>
                          <tbody>
                            {/* New row input */}
                            {addingRow && (
                              <tr className="border-b bg-success-subtle/50">
                                <td className="sticky left-0 z-[1] bg-success-subtle px-2 py-1" />
                                <td className="px-2 py-1 text-center">
                                  <span className="text-xs text-success-text font-medium">{t('grid.newRow')}</span>
                                </td>
                                {data?.fields?.map((f) => {
                                  const col = columns.find((c) => c.name === f.name);
                                  const hasDefault = !!col?.defaultValue;
                                  const autoIdentity = !!col?.isIdentity && !hasDefault;
                                  if (col?.isGenerated) {
                                    return (
                                      <td key={f.name} className="px-3 py-1 font-mono text-xs italic text-muted-foreground" title={t('grid.generated')}>
                                        {t('grid.auto')}
                                      </td>
                                    );
                                  }
                                  return (
                                    <td key={f.name} className="px-1 py-1">
                                      <Input
                                        value={newRow[f.name] ?? ''}
                                        onChange={(e) =>
                                          setNewRow((prev) => ({ ...prev, [f.name]: e.target.value }))
                                        }
                                        placeholder={hasDefault ? `(${col?.defaultValue})` : autoIdentity ? t('grid.auto') : col?.nullable ? 'NULL' : ''}
                                        className="h-7 text-xs font-mono max-md:h-11"
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') commitNewRow();
                                          if (e.key === 'Escape') {
                                            setAddingRow(false);
                                            setNewRow({});
                                          }
                                        }}
                                      />
                                    </td>
                                  );
                                })}
                                <td className="sticky right-0 z-[1] bg-success-subtle px-1 py-1 max-md:px-0">
                                  <div className="flex gap-0.5">
                                    <Button aria-label={t('grid.saveRow')}
                                      variant="ghost"
                                      size="icon"
                                      className="h-7 w-7 text-success-text max-md:h-11 max-md:w-11"
                                      onClick={commitNewRow}
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button aria-label={t('grid.cancelRow')}
                                      variant="ghost"
                                      size="icon"
                                      className="h-7 w-7 max-md:h-11 max-md:w-11"
                                      onClick={() => {
                                        setAddingRow(false);
                                        setNewRow({});
                                      }}
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            )}

                            {/* Existing rows */}
                            {filteredRows && filteredRows.length > 0 ? (
                              filteredRows.map((row, rowIdx) => {
                                const actualIdx = data!.rows.indexOf(row);
                                const isRowSelected = selectedRows.has(rowIdx);
                                return (
                                  <tr
                                    key={rowIdx}
                                    className={cn(
                                      'group border-b last:border-0',
                                      isRowSelected ? 'bg-selected' : 'hover:bg-muted/30',
                                    )}
                                  >
                                    <td className={cn(
                                      'sticky left-0 z-[1] px-2 py-1.5 text-center max-md:px-0',
                                      // Opaque, so cells scrolled underneath never show through.
                                      'bg-card',
                                      isRowSelected
                                        ? 'bg-selected'
                                        : 'group-hover:bg-hover',
                                    )}>
                                      <label className="-my-1 mx-auto flex h-6 w-6 cursor-pointer items-center justify-center max-md:-my-3 max-md:h-11 max-md:w-11">
                                        <input
                                          type="checkbox"
                                          className="h-3.5 w-3.5 rounded"
                                          checked={isRowSelected}
                                          onChange={() => toggleRowSelect(rowIdx)}
                                          aria-label={t('grid.selectRow', { number: String(((data?.page ?? page) - 1) * (data?.limit ?? 50) + actualIdx + 1) })}
                                        />
                                      </label>
                                    </td>
                                    <td className="px-2 py-1.5 text-center text-xs text-muted-foreground tabular-nums">
                                      {((data?.page ?? page) - 1) * (data?.limit ?? 50) + actualIdx + 1}
                                    </td>
                                    {data?.fields?.map((f, colIdx) => {
                                      const isEditing =
                                        editingCell?.rowIdx === actualIdx &&
                                        editingCell?.field === f.name;
                                      const isPk = pkColumns.includes(f.name);
                                      const isGen = !!columns.find((c) => c.name === f.name)?.isGenerated;

                                      if (isEditing) {
                                        return (
                                          <td key={f.name} className="px-1 py-0.5">
                                            <Input
                                              ref={editRef}
                                              value={editValue}
                                              onChange={(e) => {
                                                setEditValue(e.target.value);
                                                setEditError(null);
                                              }}
                                              onKeyDown={handleEditKeyDown}
                                              onBlur={() => {
                                                // Focus went elsewhere on purpose: do not pull it back.
                                                focusCellRef.current = null;
                                                void commitEdit();
                                              }}
                                              aria-label={t('grid.editCell', { name: f.name })}
                                              aria-invalid={!!editError}
                                              aria-describedby={editError ? 'cell-edit-error' : undefined}
                                              className={cn('h-7 text-xs font-mono max-md:h-11', editError && 'border-destructive focus-visible:ring-destructive')}
                                            />
                                            {editError && (
                                              <p id="cell-edit-error" role="alert" className="mt-0.5 whitespace-normal text-xs leading-tight text-destructive">
                                                {editError}
                                              </p>
                                            )}
                                          </td>
                                        );
                                      }

                                      return (
                                        <td
                                          key={f.name}
                                          className={cn(
                                            'truncate whitespace-nowrap px-3 py-1.5 font-mono text-xs max-md:h-11 scroll-mx-12 scroll-my-12 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
                                            !isPk && !isGen && 'cursor-pointer hover:bg-primary/5',
                                            (isPk || isGen) && 'text-muted-foreground',
                                          )}
                                          onDoubleClick={() => startEdit(actualIdx, f.name)}
                                          data-cell={`${actualIdx}:${colIdx}`}
                                          tabIndex={tabCell.row === actualIdx && tabCell.col === colIdx ? 0 : -1}
                                          onFocus={() => setActiveCell({ row: actualIdx, col: colIdx })}
                                          onKeyDown={(e) => handleCellKeyDown(e, { row: actualIdx, col: colIdx }, f.name)}
                                          aria-readonly={isPk || isGen}
                                          title={isPk ? t('grid.readOnlyKey') : isGen ? t('grid.readOnlyGenerated') : t('grid.editHint')}
                                        >
                                          {row[f.name] === null ? (
                                            <span className="text-muted-foreground italic">NULL</span>
                                          ) : typeof row[f.name] === 'boolean' ? (
                                            <Badge variant={row[f.name] ? 'default' : 'secondary'} className="text-xs">
                                              {String(row[f.name])}
                                            </Badge>
                                          ) : (
                                            typeof row[f.name] === "object" ? JSON.stringify(row[f.name]) : String(row[f.name])
                                          )}
                                        </td>
                                      );
                                    })}
                                    <td className={cn(
                                      'sticky right-0 z-[1] px-1 py-0.5 text-right max-md:px-0',
                                      // Opaque, so cells scrolled underneath never show through.
                                      'bg-card',
                                      isRowSelected
                                        ? 'bg-selected'
                                        : 'group-hover:bg-hover',
                                    )}>
                                      <div className="flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                                        <Button
                                          variant="ghost"
                                          size="icon"
                                          className="h-6 w-6 text-destructive/70 hover:text-destructive max-md:h-11 max-md:w-11"
                                          onClick={() => handleDeleteRow(row)}
                                          aria-label={t('grid.deleteRow')}
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </Button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })
                            ) : !addingRow ? (
                              <tr>
                                <td
                                  colSpan={(data?.fields?.length ?? 0) + 3}
                                  className="py-16 text-center"
                                >
                                  {/* Stays in view when the columns are wider than the screen. */}
                                  <div className="sticky left-0 w-[100cqw]">
                                  {filterText ? (
                                    <p className="text-sm text-muted-foreground">{t('grid.noMatch')}</p>
                                  ) : (
                                    <div className="flex flex-col items-center gap-3">
                                      <span className="flex h-12 w-12 items-center justify-center rounded-md text-brand-text" aria-hidden><Table2 className="h-6 w-6" /></span>
                                      <p className="font-medium">{t('grid.empty')}</p>
                                      <p className="text-sm text-muted-foreground">{t('grid.emptyHint')}</p>
                                      <div className="flex items-center gap-2 mt-2">
                                        <Button size="sm" onClick={startAddRow}>
                                          <Plus className="mr-1.5 h-3.5 w-3.5" />
                                          {t('grid.addRow')}
                                        </Button>
                                        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                                          <ImportIcon className="mr-1.5 h-3.5 w-3.5" />
                                          {t('grid.importCsv')}
                                        </Button>
                                        <Button size="sm" variant="ghost" onClick={downloadCsvTemplate}>
                                          {t('grid.template')}
                                        </Button>
                                      </div>
                                      <p className="text-xs text-muted-foreground mt-1">{t('grid.drop')}</p>
                                    </div>
                                  )}
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Pagination */}
                    {data && (data.totalPages > 1 || data.total > DEFAULT_PAGE_SIZE || pageSize > DEFAULT_PAGE_SIZE) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-sm text-muted-foreground bg-card">
                        <span>
                          {t(
                            appliedFilter
                              ? data.totalIsApprox ? 'pages.matchingMany' : 'pages.matching'
                              : data.totalIsApprox ? 'pages.positionMany' : 'pages.position',
                            {
                              count: data.total,
                              filter: appliedFilter,
                              page: data.page,
                              pages: Math.max(data.page, data.totalPages),
                            },
                          )}
                        </span>
                        <div className="flex items-center gap-1">
                          {pageSizeOptions(pageSizeCap).length > 1 && (
                            <FormSelect
                              aria-label={t('pages.size')}
                              className="mr-1 h-8 w-auto text-xs max-md:h-11"
                              value={String(pageSize)}
                              onChange={(e) => {
                                const next = Number(e.target.value);
                                setPageSizeChoice(next);
                                savePreference('basefyio_table_editor_page_size', String(next));
                              }}
                            >
                              {pageSizeOptions(pageSizeCap).map((n) => (
                                <option key={n} value={String(n)}>{t('pages.perPage', { count: n })}</option>
                              ))}
                            </FormSelect>
                          )}
                          <Button aria-label={t('pages.previous')}
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 max-md:h-11 max-md:w-11"
                            disabled={page <= 1}
                            onClick={() => loadPage(page - 1)}
                          >
                            <ChevronLeft className="h-4 w-4" />
                          </Button>
                          <Button aria-label={t('pages.next')}
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 max-md:h-11 max-md:w-11"
                            disabled={data.totalIsApprox ? data.rows.length < data.limit : page >= (data.totalPages || 1)}
                            onClick={() => loadPage(page + 1)}
                          >
                            <ChevronRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Column side panel */}
                  {/* Column changes go to public tables only (the column API has no schema). */}
                  {columnPanelOpen && selected && isPublicKey(selected) && (
                    <ColumnSidePanel
                      columns={columns}
                      tables={tables}
                      projectId={projectId}
                      tableName={selected}
                      onClose={() => setColumnPanelOpen(false)}
                      onUpdated={reloadTableData}
                      onAddColumn={() => setAddColumnOpen(true)}
                    />
                  )}
                </div>
                </>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
                <p>{t('list.select')}</p>
                <Button size="sm" variant="outline" onPointerEnter={() => CreateTableDialog.preload(locale)} onClick={() => setCreateOpen(true)} data-tour="project-tables-new">
                  <Plus className="mr-1.5 h-3.5 w-3.5" />
                  {t('tabs.new')}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Dialogs */}
      <CreateTableDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        projectId={projectId}
        existingTables={tables.map((t) => t.name)}
        onCreated={(created) => {
          loadTables();
          if (created) {
            // Open the new object inline so data can be added right away.
            setTimeout(() => openItem(keyOf(created.kind, created.name)), 0);
          }
        }}
        onCreateEntity={() => {
          setCreateOpen(false);
          setCreateEntityOpen(true);
        }}
      />
      <CreateEntityDialog
        open={createEntityOpen}
        onOpenChange={setCreateEntityOpen}
        projectId={projectId}
        onCreated={(logicalName) => {
          loadTables();
          setTimeout(() => openItem(keyOf('entity', logicalName)), 0);
        }}
      />
      <EntityVectorsDialog
        open={vectorsEntity !== null}
        onOpenChange={(o) => !o && setVectorsEntity(null)}
        projectId={projectId}
        entityName={vectorsEntity ?? ''}
        fields={entities.find((e) => e.logicalName === vectorsEntity)?.fields ?? []}
      />
      <ImportDataDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        projectId={projectId}
        tables={tables}
        defaultTargetTable={selected}
        onCompleted={() => {
          // Quiet: the spinner of a full reload takes the place of the whole editor, this dialog
          // included, and it would come back at its first step instead of showing the result.
          void loadTables({ quiet: true });
          if (selected) reloadTableData();
        }}
        onDownloadTemplate={columns.length > 0 ? downloadCsvTemplate : undefined}
      />
      {selected && (
        <DuplicateCleanerDialog
          key={selected}
          open={dedupeOpen}
          onOpenChange={setDedupeOpen}
          projectId={projectId}
          tableName={nameOf(selected)}
          schema={schemaFor(selected)}
          columns={columns}
          onCompleted={() => {
            setDedupeOpen(false);
            reloadTableData();
          }}
        />
      )}

      <Dialog open={renameTarget !== null} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('renameTable.title')}</DialogTitle>
            <DialogDescription>
              {t.rich('renameTable.description', {
                name: renameTarget ?? '',
                table: (chunks) => <span className="font-mono font-semibold">{chunks}</span>,
              })}
            </DialogDescription>
          </DialogHeader>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleRenameTable();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="rename-table">{t('rename.newName')}</Label>
              <Input id="rename-table" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={renaming}>
                {renaming ? t('rename.renaming') : t('rename.submit')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={renameEntityTarget !== null} onOpenChange={(o) => !o && setRenameEntityTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('renameEntity.title')}</DialogTitle>
            <DialogDescription>
              {t.rich('renameEntity.description', {
                name: renameEntityTarget ?? '',
                entity: (chunks) => <span className="font-mono font-semibold">{chunks}</span>,
              })}
            </DialogDescription>
          </DialogHeader>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleRenameEntity();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="rename-entity">{t('rename.newName')}</Label>
              <Input id="rename-entity" value={renameEntityValue} onChange={(e) => setRenameEntityValue(e.target.value)} autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameEntityTarget(null)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={renamingEntity}>
                {renamingEntity ? t('rename.renaming') : t('rename.submit')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {selected && isPublicKey(selected) && (
        <AddColumnDialog
          open={addColumnOpen}
          onOpenChange={setAddColumnOpen}
          projectId={projectId}
          tableName={selected}
          onAdded={reloadTableData}
        />
      )}
    </div>
  );
}
