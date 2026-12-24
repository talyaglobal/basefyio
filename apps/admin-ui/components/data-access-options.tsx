'use client';

import { useTranslations } from 'next-intl';
import type { ProjectDataAccess } from '@/lib/types';

/** What every project had before the setting existed. */
export const DEFAULT_DATA_ACCESS: ProjectDataAccess = {
  dataApi: true,
  autoGrantNewTables: true,
  rlsOnNewTables: false,
};

const OPTIONS = ['dataApi', 'autoGrantNewTables', 'rlsOnNewTables'] as const satisfies readonly (keyof ProjectDataAccess)[];

/**
 * The three data access switches as native checkboxes, shared by the New project dialog
 * and Settings → Data access.
 */
export function DataAccessCheckboxes({
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  value: ProjectDataAccess;
  onChange: (key: keyof ProjectDataAccess, checked: boolean) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const t = useTranslations('dataAccess');
  return (
    <div className="space-y-3">
      {OPTIONS.map((key) => {
        const id = `${idPrefix}-${key}`;
        return (
          <div key={key} className="flex items-start gap-3">
            <input
              id={id}
              type="checkbox"
              checked={value[key]}
              onChange={(e) => onChange(key, e.target.checked)}
              disabled={disabled}
              aria-describedby={`${id}-help`}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary disabled:opacity-50"
            />
            <div className="min-w-0 space-y-0.5">
              <label htmlFor={id} className="text-sm font-medium leading-tight">
                {t(`${key}.label`)}
              </label>
              <p id={`${id}-help`} className="text-xs text-muted-foreground">
                {t(`${key}.help`)}
                {key === 'autoGrantNewTables' && (
                  <>
                    {' '}
                    <strong className="font-semibold text-foreground">{t('autoGrantNewTables.recommendation')}</strong>
                  </>
                )}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
