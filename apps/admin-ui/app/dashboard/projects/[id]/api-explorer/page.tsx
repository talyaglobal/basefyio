'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { copyText } from '@/lib/copy-text';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import type { TableInfo, ColumnInfo, ConnectionStrings } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Copy, ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react';
import { FormSelect } from '@/components/ui/form-select';
import { errorText } from '@/lib/i18n/error-text';

// ── helpers ────────────────────────────────────────────────

function exampleValue(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('uuid')) return '"a1b2c3d4-..."';
  if (t.includes('serial') || t === 'integer' || t === 'bigint' || t === 'smallint') return '1';
  if (t.includes('numeric') || t === 'real' || t === 'double precision') return '9.99';
  if (t === 'boolean') return 'true';
  if (t.includes('timestamp') || t === 'date') return '"2025-01-15T10:30:00Z"';
  if (t === 'time') return '"10:30:00"';
  if (t.includes('json')) return '{}';
  if (t === 'bytea') return '"\\\\x..."';
  return '"value"';
}

function buildExampleBody(columns: ColumnInfo[]): string {
  const pairs = columns
    .filter((c) => !(c.isPrimary && c.defaultValue))
    .slice(0, 6)
    .map((c) => `  "${c.name}": ${exampleValue(c.type)}`);
  return `{\n${pairs.join(',\n')}\n}`;
}

// Filter values must parse as the column type: ${rowFilter} on a uuid key is a 400.
function exampleFilterValue(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('uuid')) return '00000000-0000-0000-0000-000000000000';
  if (t.includes('serial') || t.includes('int') || t.includes('numeric')) return '1';
  if (t === 'boolean') return 'true';
  return 'value';
}

// ── method badge ───────────────────────────────────────────

const METHOD_STYLES: Record<string, string> = {
  GET: 'bg-success-subtle text-success-text',
  POST: 'bg-info-subtle text-info-text',
  PATCH: 'bg-warning-subtle text-warning-text',
  DELETE: 'bg-danger-subtle text-danger-text',
};

function MethodBadge({ method }: { method: string }) {
  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold font-mono ${METHOD_STYLES[method] ?? ''}`}>
      {method}
    </span>
  );
}

// ── endpoint card ──────────────────────────────────────────

function EndpointCard({
  method,
  url,
  description,
  headers,
  queryHint,
  body,
  curlCommand,
  fetchCommand,
  response,
}: {
  method: string;
  url: string;
  description: string;
  headers: { key: string; value: string; secret?: boolean }[];
  queryHint?: string;
  body?: string;
  curlCommand: string;
  fetchCommand?: string;
  response?: string;
}) {
  const t = useTranslations('apiExplorer.endpoint');
  const tCopy = useTranslations('common.copy');
  const copyLabelled = (text: string, label: string) => void copyText(text, tCopy('done', { label }));
  const [open, setOpen] = useState(method === 'GET');

  return (
    <div
      className="rounded-lg border bg-card"
      // The GET card is the first one: it carries the tour anchor.
      data-tour={method === 'GET' ? 'project-api-explorer-endpoints' : undefined}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/50 transition-colors rounded-lg"
      >
        <MethodBadge method={method} />
        <code className="flex-1 truncate text-sm text-foreground">{url}</code>
        <span className="text-xs text-muted-foreground hidden sm:block">{description}</span>
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div className="border-t px-4 py-3 space-y-3">
          {/* Headers */}
          <div>
            <span className="text-xs font-semibold text-muted-foreground">{t('headers')}</span>
            <div className="mt-1 space-y-1">
              {headers.map((h) => (
                <div key={h.key} className="flex items-center gap-2 font-mono text-xs">
                  <span className="text-muted-foreground">{h.key}:</span>
                  <span className="truncate">{h.secret ? `${h.value.slice(0, 12)}...` : h.value}</span>
                  <Button aria-label={t('copyHeader', { header: h.key })}
                    variant="ghost"
                    size="icon"
                    className="h-5 w-5 shrink-0"
                    onClick={() => copyLabelled(h.value, h.key)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          {/* Query hint */}
          {queryHint && (
            <div>
              <span className="text-xs font-semibold text-muted-foreground">{t('filters')}</span>
              <pre className="mt-1 rounded-md bg-muted/50 p-2 text-xs overflow-x-auto whitespace-pre-wrap">{queryHint}</pre>
            </div>
          )}

          {/* Body */}
          {body && (
            <div>
              <span className="text-xs font-semibold text-muted-foreground">{t('body')}</span>
              <pre className="mt-1 rounded-md bg-muted/50 p-2 text-xs overflow-x-auto">{body}</pre>
            </div>
          )}

          {response && (
            <p className="text-xs text-muted-foreground">
              {t.rich('response', {
                response,
                strong: (words) => <strong>{words}</strong>,
                code: (words) => <code className="bg-muted px-1 rounded">{words}</code>,
              })}
            </p>
          )}

          {/* Copy curl */}
          <div className="flex justify-end gap-2">
            {fetchCommand && (
              <Button variant="outline" size="sm" className="text-xs gap-1.5" onClick={() => copyLabelled(fetchCommand, t('fetchSnippet'))}>
                <Copy className="h-3 w-3" />
                {t('copyFetch')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="text-xs gap-1.5"
              onClick={() => copyLabelled(curlCommand, t('curlCommand'))}
            >
              <Copy className="h-3 w-3" />
              {t('copyCurl')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── filter reference ───────────────────────────────────────

function FilterReference({ columns }: { columns: ColumnInfo[] }) {
  // Build examples from the selected table's real columns so they map to
  // something that actually exists; fall back to generic names if unknown.
  const t = useTranslations('apiExplorer.filters');
  const rich = {
    strong: (words: ReactNode) => <strong>{words}</strong>,
    code: (words: ReactNode) => <code className="bg-muted px-1 rounded">{words}</code>,
  };
  const any = columns[0]?.name || 'id';
  const textCol = columns.find((c) => /char|text|uuid|citext|name/i.test(c.type))?.name || any;
  const numCol = columns.find((c) => /int|numeric|decimal|real|double|serial|money/i.test(c.type))?.name || any;
  const eqCol = columns.find((c) => c.isPrimary)?.name || any;
  const dateCol = columns.find((c) => /date|time/i.test(c.type))?.name || any;
  const selectCols = columns.slice(0, 3).map((c) => c.name).join(',') || 'id';

  const filters = [
    { op: 'eq', example: `?${eqCol}=eq.5` },
    { op: 'neq', example: `?${textCol}=neq.value` },
    { op: 'gt', example: `?${numCol}=gt.18` },
    { op: 'gte', example: `?${numCol}=gte.18` },
    { op: 'lt', example: `?${numCol}=lt.100` },
    { op: 'lte', example: `?${numCol}=lte.100` },
    { op: 'like', example: `?${textCol}=like.*abc*` },
    { op: 'ilike', example: `?${textCol}=ilike.*abc*` },
    { op: 'is', example: `?${textCol}=is.null` },
    { op: 'in', example: `?${textCol}=in.(a,b)` },
  ] as const;

  return (
    <div className="rounded-lg border bg-card" data-tour="project-api-explorer-filters">
      <div className="px-4 py-3 border-b">
        <h2 className="text-sm font-semibold">{t('title')}</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          {t.rich('intro', { ...rich, separator: '&' })}
        </p>
      </div>
      <div className="p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {filters.map((f) => (
            <div key={f.op} className="flex items-start gap-2 text-xs">
              <code className="bg-muted px-1.5 py-0.5 rounded font-semibold shrink-0 min-w-[40px] text-center">{f.op}</code>
              <div>
                <code className="text-muted-foreground">{f.example}</code>
                <span className="text-muted-foreground ml-1">- {t(f.op)}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-3 pt-3 border-t space-y-1 text-xs text-muted-foreground">
          <p>{t.rich('pagination', { ...rich, example: '?limit=20&offset=0' })}</p>
          <p>{t.rich('sort', { ...rich, example: `?order=${dateCol}.desc` })}</p>
          <p>{t.rich('select', { ...rich, example: `?select=${selectCols}` })}</p>
        </div>
      </div>
    </div>
  );
}

// ── main page ──────────────────────────────────────────────

export default function ApiExplorerPage() {
  const t = useTranslations('apiExplorer');
  const tErrors = useTranslations('errors');
  const tCopy = useTranslations('common.copy');
  const copyLabelled = (text: string, label: string) => void copyText(text, tCopy('done', { label }));
  const { id: projectId } = useParams<{ id: string }>();
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [selected, setSelected] = useState('');
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [conn, setConn] = useState<ConnectionStrings | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      api.projects.tables(projectId),
      api.projects.connect(projectId),
    ])
      .then(([list, c]) => {
        // Select from the same list the dropdown shows, or the URLs name a table the dropdown cannot.
        // The embeddings store (kb_embeddings*) is the platform's own table and is
        // searched through the Embeddings API, so it is not offered here (#25).
        const pub = list.filter((tb) => tb.schema === 'public' && !/^kb_embeddings(_store)?$/.test(tb.name));
        setTables(pub);
        setConn(c);
        if (pub.length > 0) setSelected(pub[0].name);
      })
      .catch((err) => toast.error(errorText(err, tErrors)))
      .finally(() => setLoading(false));
  }, [projectId, tErrors]);

  useEffect(() => {
    if (!selected) return;
    setColumns([]);
    let current = true;
    api.projects.columns(projectId, selected).then((cols) => current && setColumns(cols)).catch(() => {});
    // The columns of the table chosen before must not end up in the examples of this one.
    return () => {
      current = false;
    };
  }, [projectId, selected]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!conn) {
    return <p className="text-sm text-muted-foreground">{t('noConnection')}</p>;
  }

  const restUrl = conn.restUrl;
  const tableUrl = `${restUrl}/${selected}`;
  const body = buildExampleBody(columns);
  const pk = columns.find((c) => c.isPrimary) ?? columns[0];
  const rowFilter = `?${pk?.name ?? 'id'}=eq.${pk ? exampleFilterValue(pk.type) : '1'}`;
  const textCol = (columns.find((c) => /char|text/i.test(c.type)) ?? columns[0])?.name;
  const dateCol = (columns.find((c) => /date|time/i.test(c.type)) ?? columns[0])?.name;
  const getHint = columns.length
    ? `?select=${columns.slice(0, 3).map((c) => c.name).join(',')}
?${textCol}=eq.value
?order=${dateCol}.desc&limit=20`
    : undefined;
  const fetchSnippet = (method: string, path: string, withBody: boolean) =>
    `await fetch('${tableUrl}${path}', {
  method: '${method}',
  headers: { apikey: '${method === 'GET' ? conn.anonKey : '<your-secret-key>'}'${withBody ? ", 'Content-Type': 'application/json'" : ''} },${withBody ? `
  body: JSON.stringify(${body.replace(/\n\s*/g, ' ')}),` : ''}
}).then((r) => r.json());`;

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title={t('title')}
        description={<>{t('description')}</>}
      />

      {/* Table selector + base URL */}
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
        <div className="flex items-center gap-2" data-tour="project-api-explorer-table">
          <label htmlFor="api-explorer-table" className="text-sm font-medium shrink-0">{t('table')}</label>
          <FormSelect
            id="api-explorer-table"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            className="h-9 min-w-[180px]"
>
            {tables.map((table) => (
              <option key={table.name} value={table.name}>
                {t('tableOption', { name: table.name, rows: String(table.rowCount ?? '') })}
              </option>
            ))}
          </FormSelect>
        </div>
        <div className="flex items-center gap-2 min-w-0" data-tour="project-api-explorer-base-url">
          <span className="text-xs text-muted-foreground shrink-0">{t('baseUrl')}</span>
          <code className="truncate text-xs bg-muted px-2 py-1 rounded">{restUrl}</code>
          <Button aria-label={t('copyRestUrl')} variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => copyLabelled(restUrl, 'REST URL')}>
            <Copy className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Warning for service key */}
      <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text" data-tour="project-api-explorer-security">
        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
        <div>
          {t.rich('securityNote', { strong: (words) => <strong>{words}</strong> })}
        </div>
      </div>

      {/* Endpoints */}
      {selected && (
        <div className="space-y-3">
          {/* GET */}
          <EndpointCard
            method="GET"
            url={`${tableUrl}?select=*&limit=10`}
            description={t('endpoint.read')}
            headers={[
              { key: 'apikey', value: conn.anonKey, secret: true },
            ]}
            queryHint={getHint}
            response="{ data: [...], count: n }"
            fetchCommand={fetchSnippet('GET', '?select=*&limit=10', false)}
            curlCommand={`curl '${tableUrl}?select=*&limit=10' \\\n  -H "apikey: ${conn.anonKey}"`}
          />

          {/* POST */}
          <EndpointCard
            method="POST"
            url={tableUrl}
            description={t('endpoint.insert')}
            headers={[
              { key: 'apikey', value: '<your-secret-key>', secret: false },
              { key: 'Content-Type', value: 'application/json' },
              { key: 'Prefer', value: 'return=representation' },
            ]}
            body={body}
            response={t('endpoint.insertedResponse')}
            fetchCommand={fetchSnippet('POST', '', true)}
            curlCommand={`curl -X POST '${tableUrl}' \\\n  -H "apikey: <your-secret-key>" \\\n  -H "Content-Type: application/json" \\\n  -H "Prefer: return=representation" \\\n  -d '${body.replace(/\n/g, '')}'`}
          />

          {/* PATCH */}
          <EndpointCard
            method="PATCH"
            url={`${tableUrl}${rowFilter}`}
            description={t('endpoint.update')}
            headers={[
              { key: 'apikey', value: '<your-secret-key>', secret: false },
              { key: 'Content-Type', value: 'application/json' },
              { key: 'Prefer', value: 'return=representation' },
            ]}
            body={body}
            response={t('endpoint.updatedResponse')}
            fetchCommand={fetchSnippet('PATCH', rowFilter, true)}
            queryHint={t('endpoint.updateHint')}
            curlCommand={`curl -X PATCH '${tableUrl}${rowFilter}' \\\n  -H "apikey: <your-secret-key>" \\\n  -H "Content-Type: application/json" \\\n  -H "Prefer: return=representation" \\\n  -d '${body.replace(/\n/g, '')}'`}
          />

          {/* DELETE */}
          <EndpointCard
            method="DELETE"
            url={`${tableUrl}${rowFilter}`}
            description={t('endpoint.delete')}
            headers={[
              { key: 'apikey', value: '<your-secret-key>', secret: false },
            ]}
            response={t('endpoint.deletedResponse')}
            fetchCommand={fetchSnippet('DELETE', rowFilter, false)}
            queryHint={t('endpoint.deleteHint')}
            curlCommand={`curl -X DELETE '${tableUrl}${rowFilter}' \\\n  -H "apikey: <your-secret-key>"`}
          />
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {t.rich('collections', {
          path: `${restUrl}/collections/<name>`,
          code: (words) => <code className="break-all bg-muted px-1 rounded">{words}</code>,
        })}
      </p>

      {/* Filter reference */}
      <FilterReference columns={columns} />
    </div>
  );
}
