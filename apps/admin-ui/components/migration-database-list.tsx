'use client';

import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Database, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatBytes } from '@/lib/firestore-migration';
import { databaseNoun, supportsBatch, isDocumentBatch, type DatabaseChoice } from '@/lib/migration-databases';
import { batchSizeText, pickedDatabases } from '@/lib/migration-batch';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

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
  const t = useTranslations('migration.databaseList');
  const tSize = useTranslations('migration');
  const serverTexts = useServerTexts();
  const noun = databaseNoun(choice.source);
  const sizeText = (bytes: number | null) => (bytes != null ? formatBytes(bytes) : t('sizeUnknown'));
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
          {t.rich(picked?.label ? 'pickedLabelled' : 'picked', {
            noun,
            database: choice.picked,
            label: picked?.label ?? '',
            total: choice.databases.length,
            host: choice.host,
            name: (chunks) => <strong className="font-medium text-foreground">{chunks}</strong>,
            rest: (chunks) => <span className="text-muted-foreground">{chunks}</span>,
          })}
        </span>
        <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={disabled} onClick={onChange}>
          {t('change', { noun })}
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

  const otherWarnings = serverTexts.report(choice).warnings;
  return (
    <div className="space-y-2" aria-live="polite">
      {choice.databases.length === 0 && !choice.allowAll ? (
        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          {t('none', { noun })}
        </p>
      ) : (
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-medium">
            {choice.allowAll ? t('legendAll') : isMulti ? t('legendMany', { noun }) : t('legendOne', { noun })}
          </legend>
          <p className="text-xs text-muted-foreground">
            {choice.allowAll
              ? t('introAll')
              : t(isMulti ? (documents ? 'introManyDocuments' : 'introManyTables') : 'introOne', {
                  noun,
                  count: n,
                  shown: `${n}${choice.moreDatabases ? '+' : ''}`,
                  host: choice.host,
                })}
          </p>
          {choice.databases.length > FILTER_FROM && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('filter', { noun })}
                aria-label={t('filter', { noun })}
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
                {filter.trim() ? t('selectAllShown') : t('selectAll')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || picked.length === 0}
                onClick={() => multi!.onSetMany((filter.trim() ? shown : choice.databases).map((d) => d.name), false)}
              >
                {t('clear')}
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {picked.length === 0 ? t('noneSelected') : t('selected', { count: picked.length, size: batchSizeText(picked, tSize, noun) })}
              </span>
            </div>
          )}
          <ul className="max-h-64 space-y-0.5 overflow-y-auto rounded-md border p-2">
            {choice.allowAll && radio(null, t('allDatabases'), `${choice.databases.length}${choice.moreDatabases ? '+' : ''}`, '__all__')}
            {isMulti && shown.map((d) => checkbox(d.name, entryLabel(d), sizeText(d.sizeBytes)))}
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
                choice.allowAll ? '' : sizeText(d.sizeBytes),
                d.name,
              ),
            )}
            {shown.length === 0 && <li className="px-1 py-2 text-xs text-muted-foreground">{t('noMatch', { noun })}</li>}
          </ul>
          {isMulti && picked.length === 1 && (
            <Button type="button" size="sm" disabled={disabled} onClick={() => multi!.onContinue(picked[0].name)}>
              {t('continueWith', { name: picked[0].name })}
            </Button>
          )}
        </fieldset>
      )}
      {otherWarnings.map((w, i) => (
        <Warning key={i}>{w}</Warning>
      ))}
      {choice.moreDatabases && otherWarnings.length === 0 && (
        <Warning>
          {t('more', { noun, limit: String(choice.databaseLimit) })}
        </Warning>
      )}
    </div>
  );
}
