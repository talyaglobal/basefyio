import type { FlowStepResult } from './flow.types';

/**
 * Template values of a flow run (#165): `{{input.x}}` reads the run's input, `{{steps.0.status}}` the
 * result of an earlier step (0-based: `ok`, `status`, `detail`, `type`), `{{run.id}}`, `{{flow.id}}`
 * and `{{flow.name}}` the run itself.
 */
export interface FlowTemplateContext {
  input: unknown;
  steps: FlowStepResult[];
  run: { id: string };
  flow: { id: string; name: string };
}

/** `{{ root.path.to.value }}`; only these roots are placeholders, any other `{{…}}` text stays as written. */
const PLACEHOLDER = /\{\{\s*((?:input|steps|run|flow)(?:\.[A-Za-z0-9_-]+)*)\s*\}\}/g;

/** Longest text one placeholder may put into a value. */
const MAX_VALUE_LENGTH = 10_000;

function lookup(ctx: FlowTemplateContext, path: string): unknown {
  let cur: unknown = ctx;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function asText(v: unknown): string {
  if (v === undefined || v === null) return '';
  const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > MAX_VALUE_LENGTH ? s.slice(0, MAX_VALUE_LENGTH) : s;
}

/**
 * Replaces the placeholders of one string. A missing value is the empty string; an object or array is
 * its JSON. With `encode` every value is URL-encoded (used for URLs, so a value cannot change the host,
 * add a path segment or a query parameter). In the path a value of only dots is refused: `..` survives the
 * encoding and would call the address one level up.
 */
export function renderTemplate(text: string, ctx: FlowTemplateContext, opts: { encode?: boolean } = {}): string {
  if (typeof text !== 'string' || !text.includes('{{')) return text;
  const pathEnd = text.search(/[?#]/);
  return text.replace(PLACEHOLDER, (_m, path: string, offset: number) => {
    const s = asText(lookup(ctx, path));
    if (!opts.encode) return s;
    if (/^\.+$/.test(s) && (pathEnd === -1 || offset < pathEnd)) {
      throw new Error(`The value of {{${path}}} cannot be used in the URL path`);
    }
    // Through a Buffer: half an emoji would make encodeURIComponent throw.
    return encodeURIComponent(Buffer.from(s, 'utf8').toString('utf8'));
  });
}

/**
 * A JSON body with every string rendered. A string that is exactly one placeholder (`"{{input.order}}"`)
 * takes the value as it is (object, number, ...), so a body can forward structured input.
 */
export function renderBody(body: unknown, ctx: FlowTemplateContext, depth = 0): unknown {
  if (depth > 20) return body;
  if (typeof body === 'string') {
    const whole = /^\{\{\s*((?:input|steps|run|flow)(?:\.[A-Za-z0-9_-]+)*)\s*\}\}$/.exec(body);
    if (whole) {
      const v = lookup(ctx, whole[1]);
      return v === undefined ? null : v;
    }
    return renderTemplate(body, ctx);
  }
  if (Array.isArray(body)) return body.map((b) => renderBody(b, ctx, depth + 1));
  if (body && typeof body === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) out[k] = renderBody(v, ctx, depth + 1);
    return out;
  }
  return body;
}

/** Header values rendered; a value with a line break after rendering is dropped (header injection). */
export function renderHeaders(
  headers: Record<string, string> | undefined,
  ctx: FlowTemplateContext,
): Record<string, string> | undefined {
  if (!headers) return headers;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const r = renderTemplate(String(v), ctx);
    if (/[\r\n]/.test(r)) continue;
    out[k] = r;
  }
  return out;
}
