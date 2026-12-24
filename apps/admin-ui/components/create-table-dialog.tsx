'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Plus, Trash2, Key, Braces, ScrollText, Table2 } from 'lucide-react';
import { FieldTypeSelector } from '@/components/field-type-selector';
import { DEFAULT_SUGGESTIONS } from '@/lib/pg-field-types';
import { createTableRlsState, mustEnableRlsAfterCreate } from '@/lib/create-table-rls';

interface ColumnDef {
  id: number;
  name: string;
  type: string;
  nullable: boolean;
  isPrimary: boolean;
  isUnique: boolean;
  defaultValue: string;
}

/** What the unified dialog created: a SQL table or a NoSQL collection. */
export type CreatedDataObject = { kind: 'sql' | 'nosql'; name: string };

interface CreateTableDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  onCreated: (created?: CreatedDataObject) => void;
  /**
   * When provided, a third "Entity" option appears; choosing it hands off to
   * the Data Engine entity builder (the parent closes this dialog).
   */
  onCreateEntity?: () => void;
  /** Names of the SQL tables that already exist, for the inline duplicate check. */
  existingTables?: string[];
}

// Words Postgres reserves: legal as a quoted name, but they break unquoted SQL.
const RESERVED_WORDS = new Set([
  'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'both', 'case', 'cast', 'check',
  'collate', 'column', 'constraint', 'create', 'current_date', 'current_time', 'current_timestamp',
  'current_user', 'default', 'desc', 'distinct', 'do', 'else', 'end', 'except', 'false', 'fetch',
  'for', 'foreign', 'from', 'grant', 'group', 'having', 'in', 'initially', 'intersect', 'into',
  'leading', 'limit', 'localtime', 'localtimestamp', 'not', 'null', 'offset', 'on', 'only', 'or',
  'order', 'placing', 'primary', 'references', 'returning', 'select', 'session_user', 'some',
  'symmetric', 'table', 'then', 'to', 'trailing', 'true', 'union', 'unique', 'user', 'using',
  'variadic', 'when', 'where', 'window', 'with',
]);

type NameIssue = 'characters' | 'tooLong' | 'taken' | 'reserved';

/** Inline feedback on a table name while it is typed: a blocking error, or a warning. Keys of `tableCreate.table.issue`. */
function tableNameIssue(name: string, existing: string[]): { error?: NameIssue; warning?: NameIssue } {
  const n = name.trim();
  if (!n) return {};
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(n)) {
    return { error: 'characters' };
  }
  if (n.length > 63) return { error: 'tooLong' };
  if (existing.some((t) => t.toLowerCase() === n.toLowerCase())) {
    return { error: 'taken' };
  }
  if (RESERVED_WORDS.has(n.toLowerCase())) {
    return { warning: 'reserved' };
  }
  return {};
}

let nextId = 1;
function makeColumn(): ColumnDef {
  return { id: nextId++, name: '', type: 'text', nullable: true, isPrimary: false, isUnique: false, defaultValue: '' };
}

function makeIdColumn(): ColumnDef {
  return { id: nextId++, name: 'id', type: 'uuid', nullable: false, isPrimary: true, isUnique: false, defaultValue: 'gen_random_uuid()' };
}

export function CreateTableDialog({ open, onOpenChange, projectId, onCreated, onCreateEntity, existingTables = [] }: CreateTableDialogProps) {
  const t = useTranslations('tableCreate');
  const tErrors = useTranslations('errors');
  const [kind, setKind] = useState<'sql' | 'nosql' | 'entity'>('sql');
  const [tableName, setTableName] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [columns, setColumns] = useState<ColumnDef[]>([makeIdColumn(), { ...makeColumn(), name: 'created_at', type: 'timestamptz', nullable: false, defaultValue: 'now()' }]);
  const [saving, setSaving] = useState(false);
  const [nameRequired, setNameRequired] = useState(false);
  const nameIssue = tableNameIssue(tableName, existingTables);
  const issueText = (issue: NameIssue) => t(`table.issue.${issue}`, { name: tableName.trim(), max: '63' });
  const nameMissing = nameRequired && !tableName.trim();
  const [rlsWanted, setRlsWanted] = useState(false);
  // Whether the project already enables RLS on every new table (Settings → Data access).
  const [projectAutoRls, setProjectAutoRls] = useState<boolean | undefined>(undefined);
  const rls = createTableRlsState(projectAutoRls, rlsWanted);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api.projects
      .get(projectId)
      .then((p) => {
        if (!cancelled) setProjectAutoRls(p.rlsOnNewTables);
      })
      .catch(() => {
        if (!cancelled) setProjectAutoRls(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  function addColumn() {
    setColumns((prev) => [...prev, makeColumn()]);
  }

  function removeColumn(id: number) {
    setColumns((prev) => prev.filter((c) => c.id !== id));
  }

  function updateColumn(id: number, field: keyof ColumnDef, value: any) {
    setColumns((prev) =>
      prev.map((c) => (c.id === id ? { ...c, [field]: value } : c)),
    );
  }

  function reset() {
    setKind('sql');
    setNameRequired(false);
    setTableName('');
    setRlsWanted(false);
    setCollectionName('');
    setColumns([makeIdColumn(), { ...makeColumn(), name: 'created_at', type: 'timestamptz', nullable: false, defaultValue: 'now()' }]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (kind === 'nosql') {
      await handleCreateCollection();
      return;
    }

    if (!tableName.trim()) {
      // Show the problem next to the field and put the cursor there, besides the toast.
      setNameRequired(true);
      toast.error(t('table.nameRequired'));
      document.getElementById('ct-name')?.focus();
      return;
    }

    if (nameIssue.error) {
      toast.error(issueText(nameIssue.error));
      return;
    }

    // An untouched empty row is ignored; one that was filled in must not vanish from the table silently.
    const unnamed = columns.find(
      (c) => !c.name.trim() && (c.type !== 'text' || !c.nullable || c.isPrimary || c.isUnique || c.defaultValue.trim()),
    );
    if (unnamed) {
      toast.error(t('table.unnamedColumn'));
      return;
    }

    const validCols = columns.filter((c) => c.name.trim());
    if (validCols.length === 0) {
      toast.error(t('table.noColumns'));
      return;
    }

    const seen = new Set<string>();
    for (const c of validCols) {
      const key = c.name.trim().toLowerCase();
      if (seen.has(key)) {
        toast.error(t('table.columnTwice', { name: c.name.trim() }));
        return;
      }
      seen.add(key);
    }

    setSaving(true);
    try {
      await api.projects.createTable(projectId, {
        name: tableName.trim(),
        columns: validCols.map((c) => ({
          name: c.name.trim(),
          type: c.type,
          nullable: c.nullable,
          isPrimary: c.isPrimary,
          isUnique: c.isUnique,
          defaultValue: c.defaultValue || undefined,
        })),
      });
      toast.success(t('table.created', { name: tableName.trim() }));
      if (mustEnableRlsAfterCreate(projectAutoRls, rlsWanted)) {
        try {
          await api.projects.dbSetRls(projectId, { table: tableName.trim(), enabled: true });
        } catch (rlsErr: any) {
          toast.error(t('table.rlsFailed', { reason: errorText(rlsErr, tErrors) }));
        }
      }
      const created: CreatedDataObject = { kind: 'sql', name: tableName.trim() };
      reset();
      onOpenChange(false);
      onCreated(created);
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateCollection() {
    const trimmed = collectionName.trim();
    if (!trimmed) {
      toast.error(t('collection.nameRequired'));
      return;
    }
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) {
      toast.error(t('collection.nameInvalid'));
      return;
    }
    if (trimmed.length > 63) {
      toast.error(t('collection.nameTooLong', { max: '63' }));
      return;
    }
    setSaving(true);
    try {
      await api.projects.createCollection(projectId, trimmed);
      toast.success(t('collection.created', { name: trimmed }));
      reset();
      onOpenChange(false);
      onCreated({ kind: 'nosql', name: trimmed });
    } catch (err: any) {
      toast.error(errorText(err, tErrors));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t(`kind.${kind}.description`)}
          </DialogDescription>
        </DialogHeader>

        <div
          className={`grid gap-2 ${onCreateEntity ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}
          role="radiogroup"
          aria-label={t('dataType')}
        >
          <button
            type="button"
            role="radio"
            aria-checked={kind === 'sql'}
            onClick={() => setKind('sql')}
            className={`flex items-center gap-2.5 rounded-lg border-2 p-2.5 text-left transition-colors ${
              kind === 'sql'
                ? 'border-primary bg-selected'
                : 'border-border hover:border-primary/40 hover:bg-muted/50'
            }`}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-text">
              <Table2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold">{t('kind.sql.name')}</p>
              <p className="text-xs text-muted-foreground">{t('kind.sql.short')}</p>
            </div>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={kind === 'nosql'}
            onClick={() => setKind('nosql')}
            className={`flex items-center gap-2.5 rounded-lg border-2 p-2.5 text-left transition-colors ${
              kind === 'nosql'
                ? 'border-primary bg-selected'
                : 'border-border hover:border-primary/40 hover:bg-muted/50'
            }`}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-text">
              <Braces className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold">{t('kind.nosql.name')}</p>
              <p className="text-xs text-muted-foreground">{t('kind.nosql.short')}</p>
            </div>
          </button>
          {onCreateEntity && (
            <button
              type="button"
              role="radio"
              aria-checked={kind === 'entity'}
              onClick={() => setKind('entity')}
              className={`flex items-center gap-2.5 rounded-lg border-2 p-2.5 text-left transition-colors ${
                kind === 'entity'
                  ? 'border-primary bg-selected'
                  : 'border-border hover:border-primary/40 hover:bg-muted/50'
              }`}
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-warning-subtle text-warning-text">
                <ScrollText className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold">{t('kind.entity.name')}</p>
                <p className="text-xs text-muted-foreground">{t('kind.entity.short')}</p>
              </div>
            </button>
          )}
        </div>

        {kind === 'sql' ? (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="ct-name">{t('table.name')}</Label>
              <Input
                id="ct-name"
                value={tableName}
                onChange={(e) => setTableName(e.target.value)}
                placeholder="users"
                aria-invalid={!!nameIssue.error || nameMissing}
              />
              {nameMissing && <p className="text-xs text-destructive" role="alert">{t('table.nameRequired')}</p>}
              {nameIssue.error && <p className="text-xs text-destructive">{issueText(nameIssue.error)}</p>}
              {!nameIssue.error && nameIssue.warning && (
                <p className="text-xs text-warning-text">{issueText(nameIssue.warning)}</p>
              )}
            </div>

            <div className="flex items-start justify-between gap-4 rounded-md border bg-card p-3">
              <div className="space-y-0.5">
                <Label htmlFor="ct-rls">{t('table.rls')}</Label>
                <p id="ct-rls-hint" className="text-xs text-muted-foreground">
                  {rls.locked
                    ? t('table.rlsLocked')
                    : t('table.rlsHint')}
                </p>
              </div>
              <Switch
                id="ct-rls"
                checked={rls.checked}
                disabled={rls.locked}
                onCheckedChange={setRlsWanted}
                aria-describedby="ct-rls-hint"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t('table.columns')}</Label>
                <Button type="button" variant="outline" size="sm" onClick={addColumn}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" />
                  {t('table.addColumn')}
                </Button>
              </div>

              {/* Column header. On a phone a column takes two lines and its buttons carry these words instead. */}
              <div className="hidden grid-cols-[1fr_140px_44px_44px_44px_140px_36px] gap-2 px-1 text-xs font-medium text-muted-foreground sm:grid">
                <span>{t('table.heading.name')}</span>
                <span>{t('table.heading.type')}</span>
                <span className="text-center">{t('table.heading.primaryKey')}</span>
                <span className="text-center">{t('table.heading.nullable')}</span>
                <span className="text-center">{t('table.heading.unique')}</span>
                <span>{t('table.heading.default')}</span>
                <span />
              </div>

              <div className="space-y-1.5">
                {columns.map((col) => (
                  <div
                    key={col.id}
                    className="flex flex-wrap items-center gap-2 rounded-md sm:grid sm:grid-cols-[1fr_140px_44px_44px_44px_140px_36px] border bg-card p-1.5 transition-colors duration-200 hover:bg-accent/55 dark:hover:bg-accent/30"
                  >
                    <Input
                      value={col.name}
                      onChange={(e) => updateColumn(col.id, 'name', e.target.value)}
                      placeholder="column_name"
                      aria-label={t('table.heading.name')}
                      className="h-8 w-[calc(50%-0.25rem)] text-sm sm:w-full"
                    />

                    <FieldTypeSelector
                      value={col.type}
                      onValueChange={(v) => updateColumn(col.id, 'type', v)}
                      compact
                      className="w-[calc(50%-0.25rem)] sm:w-full"
                    />

                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, 'isPrimary', !col.isPrimary)}
                      className={`flex h-8 min-w-8 items-center justify-center rounded-md border transition-colors sm:mx-auto sm:w-8 ${
                        col.isPrimary
                          ? 'border-warning-border bg-warning-subtle text-warning-text'
                          : 'text-muted-foreground hover:bg-accent'
                      }`}
                      title={t('table.primaryKeyTitle')}
                      aria-label={t('table.primaryKey')}
                      aria-pressed={col.isPrimary}
                    >
                      <Key className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, 'nullable', !col.nullable)}
                      className={`flex h-8 min-w-8 items-center justify-center whitespace-nowrap rounded-md border px-2 text-xs transition-colors sm:mx-auto sm:w-8 sm:px-0 sm:font-mono ${
                        col.nullable
                          ? 'border-link bg-selected text-foreground'
                          : 'text-muted-foreground hover:bg-accent'
                      }`}
                      title={t('table.nullableTitle')}
                      aria-label={t('table.nullable')}
                      aria-pressed={col.nullable}
                    >
                      <span className="sm:hidden">{t('table.heading.nullable')}</span>
                      <span className="hidden sm:inline">{col.nullable ? '?' : '!'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => updateColumn(col.id, 'isUnique', !col.isUnique)}
                      disabled={col.isPrimary}
                      className={`flex h-8 min-w-8 items-center justify-center whitespace-nowrap rounded-md border px-2 text-xs transition-colors disabled:opacity-40 sm:mx-auto sm:w-8 sm:px-0 sm:font-mono ${
                        col.isUnique && !col.isPrimary
                          ? 'border-success-border bg-success-subtle text-success-text'
                          : 'text-muted-foreground hover:bg-accent'
                      }`}
                      title={col.isPrimary ? t('table.alreadyUnique') : t('table.unique')}
                      aria-label={t('table.unique')}
                      aria-pressed={col.isUnique}
                    >
                      <span className="sm:hidden">{t('table.heading.unique')}</span>
                      <span className="hidden sm:inline">{t('table.uniqueLetter')}</span>
                    </button>

                    <div className="relative min-w-20 flex-1">
                      <Input
                        value={col.defaultValue}
                        onChange={(e) => updateColumn(col.id, 'defaultValue', e.target.value)}
                        placeholder={t('table.defaultPlaceholder')}
                        className="h-8 text-xs"
                        list={`defaults-${col.id}`}
                      />
                      {DEFAULT_SUGGESTIONS[col.type] && (
                        <datalist id={`defaults-${col.id}`}>
                          {DEFAULT_SUGGESTIONS[col.type].map((s) => (
                            <option key={s} value={s} />
                          ))}
                        </datalist>
                      )}
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive/70 hover:text-destructive"
                      onClick={() => removeColumn(col.id)}
                      disabled={columns.length <= 1}
                      aria-label={t('table.removeColumn')}
                      title={t('table.removeColumn')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? t('creating') : t('table.submit')}
              </Button>
            </DialogFooter>
          </form>
        ) : kind === 'nosql' ? (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="cc-name">{t('collection.name')}</Label>
              <Input
                id="cc-name"
                value={collectionName}
                onChange={(e) => setCollectionName(e.target.value)}
                placeholder={t('collection.placeholder')}
                maxLength={63}
                aria-describedby="cc-name-rule"
              />
              <p id="cc-name-rule" className={`text-xs ${collectionName.trim() && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(collectionName.trim()) ? 'text-danger-text' : 'text-muted-foreground'}`}>
                {t('collection.nameRule', { max: '63' })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('collection.hint')}
              </p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? t('creating') : t('collection.submit')}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('entityIntro')}
            </p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <Button type="button" onClick={() => onCreateEntity?.()}>
                {t('continue')}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
