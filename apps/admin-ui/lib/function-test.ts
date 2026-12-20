/** Pure helpers of the Test panel: build the gateway call and read the answer. */

export const TEST_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type TestMethod = (typeof TEST_METHODS)[number];

export interface HeaderRow {
  key: string;
  value: string;
}

/**
 * `<base>/api/functions/v1/<slug>[/<sub>][?query]`; each sub-path segment is encoded. A call without a key has no key
 * to name its project, so it takes the project path `<base>/api/p/<projectId>/functions/v1/<slug>` (#572).
 */
export function buildTestUrl(base: string, slug: string, subPath: string, query: string, keylessProjectId?: string): string {
  const root = base.replace(/\/+$/, '').replace(/\/api$/, '');
  const segs = subPath.split('/').filter(Boolean).map(encodeURIComponent);
  const q = query.trim().replace(/^\?/, '');
  const prefix = keylessProjectId ? `${root}/api/p/${encodeURIComponent(keylessProjectId)}` : `${root}/api`;
  return `${prefix}/functions/v1/${encodeURIComponent(slug)}${segs.length ? `/${segs.join('/')}` : ''}${q ? `?${q}` : ''}`;
}

/** Header rows to a record: empty names dropped, and `apikey` is never taken from the rows (the key field owns it). */
export function headersFromRows(rows: HeaderRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { key, value } of rows) {
    const k = key.trim();
    if (!k || k.toLowerCase() === 'apikey') continue;
    out[k] = value;
  }
  return out;
}

export type TestOutcome = 'ok' | 'function-error' | 'relay-error';

/** A platform relay error carries `x-bf-relay-error: true`; any other non-2xx is the function's own answer. */
export function classifyTestResponse(status: number, headers: Headers): TestOutcome {
  if (headers.get('x-bf-relay-error') === 'true') return 'relay-error';
  return status >= 200 && status < 300 ? 'ok' : 'function-error';
}

/** Pretty JSON when the body parses as JSON, else the text unchanged. */
export function formatBody(text: string, contentType: string | null): string {
  const looksJson = /json/i.test(contentType ?? '') || /^\s*[[{]/.test(text);
  if (!looksJson) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function relayErrorMessage(text: string): { code?: string; message: string } {
  try {
    const j = JSON.parse(text);
    if (j && typeof j === 'object') return { code: typeof j.code === 'string' ? j.code : undefined, message: String(j.message ?? text) };
  } catch {
    /* fall through */
  }
  return { message: text };
}
