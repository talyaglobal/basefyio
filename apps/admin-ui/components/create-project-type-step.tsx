'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, ChevronRight, Database, FileJson, HardDrive, Table2, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export type ProjectDatabaseType = 'RELATIONAL' | 'NOSQL';

/**
 * Step 1 of the create-project dialog: the data model as two radio cards (side by side from sm up,
 * stacked below), a link to the advisor, two tiles for starting from existing data, and a footer
 * that stays pinned while the body scrolls on short screens. The dialog content around it must be
 * a flex column without padding (create-project-dialog.tsx sets that for the 'db-type' view).
 */
export function DatabaseTypeStep({
  databaseType,
  onSelect,
  onAdvisor,
  onMigrate,
  onImportZip,
  onCancel,
  onContinue,
  notice,
  importsDisabled = false,
}: {
  databaseType: ProjectDatabaseType | null;
  onSelect: (type: ProjectDatabaseType) => void;
  onAdvisor: () => void;
  onMigrate: () => void;
  onImportZip: () => void;
  onCancel: () => void;
  onContinue: () => void;
  /** Shown above the choices (the plan's project limit). */
  notice?: React.ReactNode;
  /** The two start-from-existing-data tiles are disabled (the organization is at its project limit). */
  importsDisabled?: boolean;
}) {
  const t = useTranslations('createProject.step1');
  const existingId = useId();
  return (
    <>
      <DialogHeader className="shrink-0 px-6 pb-4 pr-12 pt-6 text-left">
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>{t('description')}</DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-5">
        {notice}

        <fieldset className="min-w-0 space-y-2.5">
          <legend className="sr-only">{t('dataModel')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <ModelCard
              value="RELATIONAL"
              checked={databaseType === 'RELATIONAL'}
              onSelect={onSelect}
              icon={Table2}
              title={t('relational')}
              badge="PostgreSQL"
              description={t('relationalText')}
              example={
                <span className="block overflow-hidden rounded-sm border bg-background font-mono text-xs leading-5" aria-hidden>
                  <span className="grid grid-cols-[2rem_3rem_1fr] border-b bg-muted/60 text-muted-foreground">
                    {/* i18n-lint-disable-next-line -- a sample table */}
                    <span className="px-2">id</span>
                    {/* i18n-lint-disable-next-line -- a sample table */}
                    <span className="px-2">name</span>
                    {/* i18n-lint-disable-next-line -- a sample table */}
                    <span className="px-2">email</span>
                  </span>
                  <span className="grid grid-cols-[2rem_3rem_1fr]">
                    <span className="px-2">1</span>
                    {/* i18n-lint-disable-next-line -- a sample table */}
                    <span className="px-2">Ada</span>
                    <span className="truncate px-2">ada@example.com</span>
                  </span>
                </span>
              }
              exampleCaption={t('relationalExample')}
            />
            <ModelCard
              value="NOSQL"
              checked={databaseType === 'NOSQL'}
              onSelect={onSelect}
              icon={FileJson}
              title={t('nosql')}
              badge={t('nosqlBadge')}
              description={t('nosqlText')}
              example={
                <span className="block overflow-hidden whitespace-pre rounded-sm border bg-background px-2 font-mono text-xs leading-5 text-muted-foreground" aria-hidden>
                  {'{ "id": "usr_1", "name": "Ada",\n  "tags": ["admin", "beta"] }'}
                </span>
              }
              exampleCaption={t('nosqlExample')}
            />
          </div>
          <p className="flex flex-wrap items-center gap-x-1.5 text-body-sm text-muted-foreground">
            {t('notSure')}
            <Button type="button" variant="link" onClick={onAdvisor} className="gap-1 text-body-sm">
              {t('recommend')}
              <ArrowRight aria-hidden />
            </Button>
          </p>
        </fieldset>

        <section aria-labelledby={existingId} className="space-y-2">
          <h3 id={existingId} className="text-caption text-muted-foreground">
            {t('existing')}
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <OptionTile icon={Database} title={t('migrate')} hint={t('migrateHint')} onClick={onMigrate} disabled={importsDisabled} />
            <OptionTile icon={HardDrive} title={t('zip')} hint={t('zipHint')} onClick={onImportZip} disabled={importsDisabled} />
          </div>
        </section>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t px-6 py-3">
        <span className="mr-auto text-caption text-muted-foreground">{t('step')}</span>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="button" disabled={!databaseType} onClick={onContinue}>
          {t('continue')}
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </>
  );
}

function ModelCard({
  value,
  checked,
  onSelect,
  icon: Icon,
  title,
  badge,
  description,
  example,
  exampleCaption,
}: {
  value: ProjectDatabaseType;
  checked: boolean;
  onSelect: (type: ProjectDatabaseType) => void;
  icon: LucideIcon;
  title: string;
  badge: string;
  description: string;
  example: React.ReactNode;
  exampleCaption: string;
}) {
  const id = useId();
  return (
    // A native radio inside the label: arrow keys move between the two cards, Space selects, and the
    // card draws the focus ring while the radio has keyboard focus.
    <label
      htmlFor={`${id}-input`}
      className={cn(
        'flex cursor-pointer flex-col gap-3 rounded-md border bg-card p-4 ring-offset-background transition-[border-color,background-color,box-shadow] duration-fast ease-md-standard',
        'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2',
        checked ? 'border-primary bg-selected ring-1 ring-primary' : 'border-border hover:border-border-strong hover:bg-hover',
      )}
    >
      <span className="flex items-start gap-3">
        <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', checked ? 'text-brand-text' : 'text-muted-foreground')} aria-hidden />
        <span className="min-w-0 flex-1">
          <span id={`${id}-title`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold">{title}</span>
            <Badge variant="secondary" className="text-xs">
              {badge}
            </Badge>
          </span>
          <span id={`${id}-desc`} className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            {description}
          </span>
        </span>
        <input
          id={`${id}-input`}
          type="radio"
          name="project-database-type"
          value={value}
          checked={checked}
          onChange={() => onSelect(value)}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-desc`}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-primary focus-visible:outline-none dark:[color-scheme:dark]"
        />
      </span>
      <span className="mt-auto block space-y-1">
        {example}
        <span className="block text-xs text-muted-foreground">{exampleCaption}</span>
      </span>
    </label>
  );
}

function OptionTile({
  icon: Icon,
  title,
  hint,
  onClick,
  disabled = false,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="group flex disabled:pointer-events-none disabled:opacity-50 min-h-14 items-center gap-3 rounded-md border bg-card px-3 py-2.5 text-left ring-offset-background transition-[border-color,background-color] duration-fast ease-md-standard hover:border-border-strong hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
    </button>
  );
}
