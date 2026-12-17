/**
 * Argument parsing for `basefyio functions triggers ...` (event triggers). Pure helpers so they can be tested
 * without a server; the server checks everything again.
 */
import { PackError } from './functions.js';

export const TRIGGER_SOURCES = ['database', 'storage', 'auth'] as const;
export type TriggerSourceArg = (typeof TRIGGER_SOURCES)[number];

export const SOURCE_EVENTS: Record<TriggerSourceArg, readonly string[]> = {
  database: ['insert', 'update', 'delete'],
  storage: ['object.created', 'object.deleted'],
  auth: ['user.created', 'user.signed_in', 'user.deleted'],
};

const SOURCE_ALIASES: Record<string, TriggerSourceArg> = { database: 'database', db: 'database', table: 'database', storage: 'storage', auth: 'auth' };
const EVENT_ALIASES: Record<string, string> = {
  created: 'object.created',
  deleted: 'object.deleted',
  'user.signed-in': 'user.signed_in',
  signed_in: 'user.signed_in',
  'signed-in': 'user.signed_in',
  signin: 'user.signed_in',
};
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const BUCKET = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export interface TriggerCreateBody {
  source: TriggerSourceArg;
  events?: string[];
  schema?: string;
  table?: string;
  bucket?: string;
  maxAttempts?: number;
  enabled?: boolean;
}

export function parseSourceArg(raw: string): TriggerSourceArg {
  const s = SOURCE_ALIASES[String(raw ?? '').trim().toLowerCase()];
  if (!s) throw new PackError(`The source must be one of: ${TRIGGER_SOURCES.join(', ')}.`);
  return s;
}

/** "insert,update" → ['insert','update']; short forms ("created", "signed-in") are expanded per source. */
export function parseEventsArg(source: TriggerSourceArg, raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const allowed = SOURCE_EVENTS[source];
  const list = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .map((e) => {
      if (allowed.includes(e)) return e;
      if (source === 'auth' && allowed.includes(`user.${e}`)) return `user.${e}`;
      return EVENT_ALIASES[e] ?? e;
    });
  const bad = list.filter((e) => !allowed.includes(e));
  if (!list.length || bad.length) throw new PackError(`--events for ${source} must be a comma-separated list of: ${allowed.join(', ')}.`);
  return [...new Set(list)];
}

/** "orders" → public.orders; "sales.orders" → sales.orders. Quoted or dotted names are not accepted here. */
export function parseTableArg(raw: string | undefined): { schema: string; table: string } {
  const parts = String(raw ?? '').trim().split('.');
  const [schema, table] = parts.length === 1 ? ['public', parts[0]] : parts.length === 2 ? parts : ['', ''];
  if (!IDENT.test(schema) || !IDENT.test(table)) {
    throw new PackError('A database trigger needs a table: <table> or <schema>.<table> (letters, digits and _).');
  }
  return { schema, table };
}

export function parseMaxAttemptsArg(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new PackError('--max-attempts must be a whole number from 1 to 10.');
  return n;
}

/** The body of POST .../triggers from `triggers add <name> <source> [target]`. */
export function buildTriggerBody(
  sourceArg: string,
  target: string | undefined,
  options: { events?: string; maxAttempts?: string; disabled?: boolean },
): TriggerCreateBody {
  const source = parseSourceArg(sourceArg);
  const body: TriggerCreateBody = { source };
  if (source === 'database') Object.assign(body, parseTableArg(target));
  else if (source === 'storage') {
    if (target) {
      if (!BUCKET.test(target)) throw new PackError('The bucket must be a bucket name (lower case letters, digits, ".", "-" and "_").');
      body.bucket = target;
    }
  } else if (target) throw new PackError('An auth trigger takes no target.');
  const events = parseEventsArg(source, options.events);
  if (events) body.events = events;
  const attempts = parseMaxAttemptsArg(options.maxAttempts);
  if (attempts !== undefined) body.maxAttempts = attempts;
  if (options.disabled) body.enabled = false;
  return body;
}

export const EVENT_STATUSES = ['pending', 'running', 'delivered', 'failed', 'dead'] as const;

export function parseStatusArg(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim().toLowerCase();
  if (!(EVENT_STATUSES as readonly string[]).includes(s)) throw new PackError(`--status must be one of: ${EVENT_STATUSES.join(', ')}.`);
  return s;
}

/** What a trigger watches, for a table cell. */
export function triggerTarget(t: { source: string; schema: string | null; table: string | null; bucket: string | null }): string {
  if (t.source === 'database') return `${t.schema ?? 'public'}.${t.table ?? '?'}`;
  if (t.source === 'storage') return t.bucket ? `bucket ${t.bucket}` : 'every bucket';
  return 'users';
}

/** The `Prefer` header that asks for an async run (202 + invocation id). */
export const ASYNC_PREFER = 'respond-async';
