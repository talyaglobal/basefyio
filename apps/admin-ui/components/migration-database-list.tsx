'use client';

import { useId, useMemo, useState } from 'react';
import { AlertTriangle, Database, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { databaseNoun, databaseSizeText, supportsBatch, isDocumentBatch, type DatabaseChoice } from '@/lib/migration-databases';
import { batchSizeText, pickedDatabases } from '@/lib/migration-batch';

/** Entries above this count get a filter box. */
const FILTER_FROM = 12;

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

/** A run over several databases (every listing source but Appwrite): the list ticks instead of picking one. */
export interface MultiPick {
  onToggle: (name: string, on: boolean) => void;
  /** "Select all" / "Clear" over the shown (filtered) entries. */
  onSetMany: (names: string[], on: boolean) => void;
  /** One ticked: go on with it as a single pick (it is tested, then its tables or its proposal show). */
  onContinue: (name: string) => void;
}

/**
 * The databases a source server listed after a test without a database: one radio per database (name and size).
 * Picking one fills the database and tests again (the dialog does that); once a database is picked the list folds
 * into one line with "Change database". Appwrite keeps "All databases" as its first choice and never folds.
 * With `multi` each entry is a checkbox instead: one ticked goes on as a single pick ("Continue with"), two or more
 * make a run over several databases, one new project each (MongoDB and Couchbase: with the proposed layout, unreviewed).
 */
export function MigrationDatabaseList({
  choice,
  onPick,
  onChange,
  disabled,
  multi,
}: {
  choice: DatabaseChoice;
  /** A database was chosen (Appwrite: null for every database). */
  onPick: (name: string | null) => void;
  /** "Change database": back to the list. */
  onChange: () => void;
  disabled?: boolean;
  multi?: MultiPick;
}) {
  const noun = databaseNoun(choice.source);
  const Noun = noun === 'bucket' ? 'Bucket' : 'Database';
  const groupName = `migration-${choice.source}-database-${useId()}`;
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return choice.databases;
    return choice.databases.filter((d) => d.name.toLowerCase().includes(q) || (d.label ?? '').toLowerCase().includes(q));
  }, [choice.databases, filter]);

  if (!choice.allowAll && choice.picked !== null) {
    const picked = choice.databases.find((d) => d.name === choice.picked);
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs">
        <Database className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 break-words">
          {Noun} <strong className="font-medium text-foreground">{choice.picked}</strong>
          {picked?.label ? ` (${picked.label})` : ''}
          <span className="text-muted-foreground"> · one of {choice.databases.length} on {choice.host}</span>
        </span>
        <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={disabled} onClick={onChange}>
          Change {noun}
        </Button>
      </div>
    );
  }

  const radio = (value: string | null, label: React.ReactNode, detail: string, key: string) => {
    const checked = choice.picked === value;
    return (
      <li key={key}>
        <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-hover">
          <input
            type="radio"
            name={groupName}
            value={value ?? ''}
            className="h-3.5 w-3.5 shrink-0 accent-primary"
            checked={checked}
            disabled={disabled}
            onChange={() => onPick(value)}
          />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>
        </label>
      </li>
    );
  };

  const ticked = new Set(choice.pickedMany);
  const checkbox = (name: string, label: React.ReactNode, detail: string) => (
    <li key={name}>
      <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-hover">
        <input
          type="checkbox"
          value={name}
          className="h-3.5 w-3.5 shrink-0 accent-primary"
          checked={ticked.has(name)}
          disabled={disabled}
          onChange={(e) => multi?.onToggle(name, e.target.checked)}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>
      </label>
    </li>
  );
  const isMulti = !!multi && !choice.allowAll;
  const picked = isMulti ? pickedDatabases(choice) : [];
  const documents = supportsBatch(choice.source) && isDocumentBatch(choice.source);
  const n = choice.databases.length;
  const entryLabel = (d: DatabaseChoice['databases'][number]) =>
    d.label ? (
      <>
        {d.label} <span className="text-xs text-muted-foreground">{d.name}</span>
      </>
    ) : (
      d.name
    );

  const otherWarnings = choice.warnings;
  return (
    <div className="space-y-2" aria-live="polite">
      {choice.databases.length === 0 && !choice.allowAll ? (
        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          This login can see no {noun}s on the server. Type the {noun} name in the form and test again.
        </p>
      ) : (
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-medium">
            {choice.allowAll ? 'Databases to copy' : isMulti ? `Choose the ${noun}s to migrate` : `Choose the ${noun} to migrate`}
          </legend>
          <p className="text-xs text-muted-foreground">
            {choice.allowAll
              ? 'Copy every database of the project, or pick one. Picking one tests the connection again for it.'
              : isMulti
                ? `${n}${choice.moreDatabases ? '+' : ''} ${noun}${n === 1 ? '' : 's'} on ${choice.host}. ${
                    documents
                      ? `Tick one to review its collections and proposal, or several: each becomes its own new project, migrated one after the other with every collection in the proposed layout.`
                      : `Tick one to choose its tables, or several: each becomes its own new project, migrated one after the other with all its tables.`
                  }`
                : `${choice.databases.length}${choice.moreDatabases ? '+' : ''} ${noun}${choice.databases.length === 1 ? '' : 's'} on ${choice.host}. Pick one ${noun} per migration; picking one tests the connection again for it.`}
          </p>
          {choice.databases.length > FILTER_FROM && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={`Filter ${noun}s`}
                aria-label={`Filter ${noun}s`}
                className="h-8 pl-8 text-sm"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          )}
          {isMulti && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || shown.length === 0}
                onClick={() => multi!.onSetMany(shown.map((d) => d.name), true)}
              >
                {filter.trim() ? 'Select all shown' : 'Select all'}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || picked.length === 0}
                onClick={() => multi!.onSetMany((filter.trim() ? shown : choice.databases).map((d) => d.name), false)}
              >
                Clear
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {picked.length === 0 ? 'None selected' : `${picked.length} selected: ${batchSizeText(picked, noun)}`}
              </span>
            </div>
          )}
          <ul className="max-h-64 space-y-0.5 overflow-y-auto rounded-md border p-2">
            {choice.allowAll && radio(null, 'All databases', `${choice.databases.length}${choice.moreDatabases ? '+' : ''}`, '__all__')}
            {isMulti && shown.map((d) => checkbox(d.name, entryLabel(d), databaseSizeText(d.sizeBytes)))}
            {!isMulti && shown.map((d) =>
              radio(
                d.name,
                d.label ? (
                  <>
                    {d.label} <span className="text-xs text-muted-foreground">{d.name}</span>
                  </>
                ) : (
                  d.name
                ),
                choice.allowAll ? '' : databaseSizeText(d.sizeBytes),
                d.name,
              ),
            )}
            {shown.length === 0 && <li className="px-1 py-2 text-xs text-muted-foreground">No {noun} matches the filter.</li>}
          </ul>
          {isMulti && picked.length === 1 && (
            <Button type="button" size="sm" disabled={disabled} onClick={() => multi!.onContinue(picked[0].name)}>
              Continue with {picked[0].name}
            </Button>
          )}
        </fieldset>
      )}
      {otherWarnings.map((w, i) => (
        <Warning key={i}>{w}</Warning>
      ))}
      {choice.moreDatabases && otherWarnings.length === 0 && (
        <Warning>
          The server has more {noun}s than the first {choice.databaseLimit} listed here. Type the name of another one in
          the form to use it.
        </Warning>
      )}
    </div>
  );
}
