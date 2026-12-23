'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Database, KeyRound, Link2, ListTree, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatNumber } from '@/lib/format';
import type { SourceTableInfo } from '@/lib/types';
import { checkState, groupTablesBySchema, setMany, tableKey, type CheckState } from '@/lib/migration-tables';

function TriCheckbox({
  state,
  onChange,
  disabled,
  label,
}: {
  state: CheckState;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="h-3.5 w-3.5 shrink-0 accent-primary"
      checked={state === 'all'}
      aria-checked={state === 'some' ? 'mixed' : state === 'all'}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/**
 * The source's tables as database › schema › table, each with a checkbox. Row
 * estimates, indexes and keys appear when the validate answer has them (a direct
 * connection); through the API only names, primary keys and foreign keys are known.
 */
export function MigrationTablePicker({
  tables,
  selected,
  onChange,
  databaseName,
  disabled,
  noun,
  emptyText,
  rowsNoun,
}: {
  tables: readonly SourceTableInfo[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  databaseName: string;
  disabled?: boolean;
  /** What the rows are called (document sources list collections); defaults to tables. */
  noun?: { one: string; many: string; title: string };
  emptyText?: string;
  rowsNoun?: string;
}) {
  const t = useTranslations('migration.tablePicker');
  // The dialog names what it lists; here that picks a whole message, the words themselves are not used.
  const kind = noun?.one === 'collection' ? 'collection' : 'table';
  const unit = rowsNoun === 'documents' ? 'documents' : 'rows';
  const [filter, setFilter] = useState('');
  const groups = useMemo(() => groupTablesBySchema(tables, filter), [tables, filter]);
  const visibleKeys = useMemo(() => groups.flatMap((g) => g.tables.map(tableKey)), [groups]);
  const filtering = filter.trim() !== '';

  if (tables.length === 0) {
    return (
      <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
        {emptyText ?? t('empty')}
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">{t('title', { kind })}</p>
        <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {t('selected', { selected: selected.size, total: tables.length })}
        </span>
        <div className="ml-auto flex gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled || visibleKeys.length === 0}
            onClick={() => onChange(setMany(selected, visibleKeys, true))}
          >
            {filtering ? t('selectShown') : t('selectAll')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled || visibleKeys.length === 0}
            onClick={() => onChange(setMany(selected, visibleKeys, false))}
          >
            {filtering ? t('clearShown') : t('clear')}
          </Button>
        </div>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('filter', { kind })}
          aria-label={t('filter', { kind })}
          className="h-8 pl-8 text-sm"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="max-h-64 overflow-y-auto rounded-md border p-2">
        <p className="flex items-center gap-1.5 px-1 pb-1 text-xs font-medium text-muted-foreground">
          <Database className="h-3.5 w-3.5" aria-hidden />
          {databaseName}
        </p>
        {groups.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{t('noMatch', { kind })}</p>}
        {groups.map((group) => {
          const keys = group.tables.map(tableKey);
          const state = checkState(keys, selected);
          return (
            <fieldset key={group.schema} className="ml-2 border-l pl-2">
              <legend className="flex items-center gap-2 px-1 py-1 text-sm">
                <TriCheckbox
                  state={state}
                  disabled={disabled}
                  label={t(filtering ? 'selectSchemaFiltered' : 'selectSchema', { kind, schema: group.schema })}
                  onChange={(on) => onChange(setMany(selected, keys, on))}
                />
                <ListTree className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                <span className="font-medium">{group.schema}</span>
                <span className="text-xs text-muted-foreground tabular-nums">({group.tables.length})</span>
              </legend>
              <ul className="ml-3 space-y-0.5">
                {group.tables.map((table) => {
                  const key = tableKey(table);
                  const id = `mig-table-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
                  const facts: string[] = [];
                  if (table.rows != null) facts.push(t('aboutRows', { unit, count: table.rows }));
                  if (table.indexes != null) facts.push(t('indexes', { count: table.indexes }));
                  if (table.uniques) facts.push(t('unique', { count: table.uniques }));
                  return (
                    <li key={key} className="flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 hover:bg-hover">
                      <input
                        id={id}
                        type="checkbox"
                        className="h-3.5 w-3.5 shrink-0 accent-primary"
                        checked={selected.has(key)}
                        disabled={disabled}
                        onChange={(e) => onChange(setMany(selected, [key], e.target.checked))}
                      />
                      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer truncate text-sm" title={key}>
                        {table.name}
                      </label>
                      <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
                        {facts.length > 0 && <span>{facts.join(' · ')}</span>}
                        {table.primaryKey && (
                          <span className="inline-flex items-center gap-0.5" title={t('hasPrimaryKey')}>
                            <KeyRound className="h-3 w-3" aria-hidden />
                            <span className="sr-only">{t('primaryKey')}</span>
                            <span aria-hidden>PK</span>
                          </span>
                        )}
                        {table.references.length > 0 && (
                          <span
                            className="inline-flex items-center gap-0.5"
                            title={t('foreignKeysTo', { tables: table.references.join(', ') })}
                          >
                            <Link2 className="h-3 w-3" aria-hidden />
                            <span aria-hidden>{table.references.length} FK</span>
                            <span className="sr-only">
                              {t('foreignKeys', { count: table.references.length, tables: table.references.join(', ') })}
                            </span>
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}
