'use client';

import type { SchemaObjectChoice } from '@/lib/migration-tables';

/**
 * Whether a migration carries the source's indexes and foreign keys. Only the
 * direct connection (the database password) copies the schema, so without it
 * both stay off and the reason is shown instead.
 */
export function MigrationSchemaOptions({
  value,
  onChange,
  passwordGiven,
  disabled,
}: {
  value: SchemaObjectChoice;
  onChange: (next: SchemaObjectChoice) => void;
  passwordGiven: boolean;
  disabled?: boolean;
}) {
  const off = disabled || !passwordGiven;
  const options = [
    { key: 'indexes' as const, id: 'mig-copy-indexes', label: 'Copy indexes' },
    { key: 'foreignKeys' as const, id: 'mig-copy-foreign-keys', label: 'Copy foreign keys (referential integrity)' },
  ];
  return (
    <fieldset className="min-w-0 space-y-1.5 rounded-md border px-3 py-2.5" aria-describedby="mig-schema-options-note">
      <legend className="sr-only">Schema objects to copy</legend>
      {options.map((o) => (
        <div key={o.key} className="flex min-w-0 items-start gap-2">
          <input
            id={o.id}
            type="checkbox"
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
            checked={passwordGiven && value[o.key] !== false}
            disabled={off}
            onChange={(e) => onChange({ ...value, [o.key]: e.target.checked })}
          />
          <label htmlFor={o.id} className={`min-w-0 break-words text-sm ${off ? 'text-muted-foreground' : 'cursor-pointer'}`}>
            {o.label}
          </label>
        </div>
      ))}
      <p id="mig-schema-options-note" className="text-xs text-muted-foreground">
        {passwordGiven
          ? 'Primary keys and unique constraints are always copied.'
          : 'Needs the database password: without it, tables are rebuilt with their primary keys only.'}
      </p>
    </fieldset>
  );
}
