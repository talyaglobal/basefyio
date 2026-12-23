'use client';

import { useTranslations } from 'next-intl';

/** The read-only Schemas, Columns and Enums tabs of the Database page (#41). */
export function ReadOnlyListing({ tab, rows }: { tab: 'schemas' | 'columns' | 'enums'; rows: any[] }) {
  const t = useTranslations('database.listing');
  if (rows.length === 0) {
    return <div className="rounded-md border bg-muted/30 p-6 text-center text-sm text-muted-foreground">{t('noMatch')}</div>;
  }
  const th = 'px-3 py-2 whitespace-nowrap';
  return (
    <div className="max-h-[70vh] overflow-auto rounded-md border" data-testid={`db-${tab}-list`}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted">
          <tr className="border-b text-left">
            {tab === 'schemas' && <><th className={th}>{t('name')}</th><th className={th}>{t('owner')}</th><th className={th}>{t('tables')}</th><th className={th}>{t('views')}</th><th className={th}>{t('functions')}</th><th className={th}>{t('comment')}</th></>}
            {tab === 'columns' && <><th className={th}>{t('schema')}</th><th className={th}>{t('table')}</th><th className={th}>{t('column')}</th><th className={th}>{t('type')}</th><th className={th}>{t('nullable')}</th><th className={th}>{t('default')}</th><th className={th}>{t('comment')}</th></>}
            {tab === 'enums' && <><th className={th}>{t('schema')}</th><th className={th}>{t('name')}</th><th className={th}>{t('values')}</th><th className={th}>{t('comment')}</th></>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b last:border-0 align-top">
              {tab === 'schemas' && (
                <>
                  <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{r.owner}</td>
                  <td className="px-3 py-2 text-xs">{r.tables}</td>
                  <td className="px-3 py-2 text-xs">{r.views}</td>
                  <td className="px-3 py-2 text-xs">{r.functions}</td>
                  <td className="max-w-[320px] px-3 py-2 text-xs text-muted-foreground">{r.comment || ''}</td>
                </>
              )}
              {tab === 'columns' && (
                <>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{r.schema}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                    {r.table}
                    {r.tableType !== 'table' && <span className="ml-1.5 rounded bg-muted px-1 py-0.5 font-sans text-xs text-muted-foreground">{r.tableType}</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                    {r.name}
                    {r.isPrimaryKey && <span className="ml-1.5 rounded bg-selected px-1 py-0.5 font-sans text-xs text-primary">PK</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.type}</td>
                  <td className="px-3 py-2 text-xs">{r.nullable ? t('yes') : t('no')}</td>
                  <td className="max-w-[240px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={r.default ?? ''}>{r.default ?? ''}</td>
                  <td className="max-w-[240px] px-3 py-2 text-xs text-muted-foreground">{r.comment || ''}</td>
                </>
              )}
              {tab === 'enums' && (
                <>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{r.schema}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.name}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {(Array.isArray(r.values) ? (r.values as string[]) : []).map((v) => (
                        <span key={v} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{v}</span>
                      ))}
                    </div>
                  </td>
                  <td className="max-w-[320px] px-3 py-2 text-xs text-muted-foreground">{r.comment || ''}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

