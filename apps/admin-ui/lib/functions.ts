/** Types and pure helpers of the Functions dashboard (control-plane shapes: edge-functions plan, R12). */

export type FunctionAuthMode = 'key' | 'user' | 'public';
export const AUTH_MODES: FunctionAuthMode[] = ['key', 'user', 'public'];

export const AUTH_MODE_LABEL: Record<FunctionAuthMode, string> = {
  key: 'Project key',
  user: 'Signed-in user',
  public: 'Public',
};

export const AUTH_MODE_HELP: Record<FunctionAuthMode, string> = {
  key: 'Callers send the project key (apikey header).',
  user: 'Callers send the project key and a signed-in user token.',
  public: 'Anyone can call it. Use for webhooks from other services and check the signature in your code.',
};

export interface FunctionsCapability {
  available: boolean;
  blockedBy: string | null;
  runtime: string | null;
}

export interface EdgeFunction {
  id: string;
  slug: string;
  name: string;
  authMode: FunctionAuthMode;
  enabled: boolean;
  activeVersion: number | null;
  path: string;
  createdAt: string;
  updatedAt: string;
}

export type VersionStatus = 'PENDING' | 'BUILDING' | 'READY' | 'FAILED' | string;

export interface EdgeFunctionVersion {
  id: string;
  number: number;
  status: VersionStatus;
  active: boolean;
  sourceSha256: string;
  sourceSize: number;
  fileCount: number;
  unpackedSize: number;
  entrypoint: string;
  bundleSha256: string | null;
  buildLog: string | null;
  createdAt: string;
  builtAt: string | null;
}

export interface DeployResult {
  function: EdgeFunction;
  version: EdgeFunctionVersion;
}

export type InvocationStatus = 'ok' | 'error' | 'timeout' | 'crashed' | 'rejected';

export interface FunctionInvocation {
  id: string;
  status: InvocationStatus;
  httpStatus: number | null;
  durationMs: number | null;
  cpuMs: number | null;
  trigger: 'http' | 'cron';
  startedAt: string;
  error: string | null;
}

export type LogLevel = 'debug' | 'info' | 'log' | 'warn' | 'error';

export interface FunctionLogLine {
  id?: string;
  ts: string;
  level: LogLevel;
  invocationId?: string | null;
  message: string;
}

export interface FunctionInvocationDetail extends FunctionInvocation {
  logs: FunctionLogLine[];
}

export interface InvocationPage {
  items: FunctionInvocation[];
  nextBefore: string | null;
}

export interface LogsPage {
  items: FunctionLogLine[];
  dropped: number;
}

export interface FunctionsUsage {
  invocationsMonth: number;
  computeMsMonth: number;
  limits: {
    invocationsMonth: number | null;
    wallClockMs: number | null;
    memoryMb: number | null;
    concurrency: number | null;
    functions: number | null;
  };
}

/** Plan limits of Functions as the API reports them (function-limits.ts, table v2). */
export interface FunctionsPlanLimits {
  invocationsMonth: number;
  wallClockMs: number;
  cpuMs: number;
  memoryMb: number;
  concurrency: number;
  functions: number;
  maxBodyBytes: number;
  scheduleMinMinutes: number;
}

/** GET/PUT /projects/:id/functions/settings: the project switch and its plan facts. */
export interface FunctionsSettings {
  enabled: boolean;
  suspended: boolean;
  suspendedReason: string | null;
  planIncluded: boolean;
  planName: string;
  freeTier: boolean;
  freeProjects: { used: number; cap: number } | null;
  limits: FunctionsPlanLimits;
}

/** GET /teams/:id/functions/usage: the Functions line of the Usage page. Nothing is billed (hard stop). */
export interface TeamFunctionsUsage {
  planName: string;
  planIncluded: boolean;
  freeTier: boolean;
  billed: false;
  limits: FunctionsPlanLimits;
  projects: Array<{ projectId: string; name: string; enabled: boolean; suspended: boolean; invocationsMonth: number; computeMsMonth: number }>;
  totals: { invocationsMonth: number; computeMsMonth: number };
}

/** Root console: GET /admin/console/functions. */
export interface FunctionsConsoleOverview {
  server: boolean;
  killSwitchOpen: boolean;
  defaultOnForNewProjects: boolean;
  freeProjectsPerAccount: number;
  enabledProjects: number;
  inflight: { total: number; free: number; maxInflight: number; maxFreeInflight: number; projects: number } | null;
  suspended: Array<{ projectId: string; name: string; slug: string; suspension: { at: string; by: string; reason: string } | null }>;
  topConsumers: Array<{
    projectId: string;
    name: string | null;
    slug: string | null;
    teamName: string | null;
    status: string;
    planName: string | null;
    freeTier: boolean | null;
    invocationsMonth: number;
    computeMsMonth: number;
    invocationsLimit: number;
    percentOfLimit: number | null;
  }>;
  signals: Array<{ kind: string; severity: 'info' | 'warning' | 'high'; projectId?: string; accountId?: string; value: number; detail: string }>;
}

export interface FunctionsEgressEntry {
  projectId: string | null;
  host: string;
  port: number;
  decision: 'allow' | 'deny';
  count: number;
}

export interface FunctionSecret {
  name: string;
  digest: string;
  createdAt: string;
  updatedAt: string;
}

/** Hidden unless the server says so; a failed or malformed answer counts as "not available". */
export function isCapabilityAvailable(cap: Partial<FunctionsCapability> | null | undefined): boolean {
  return !!cap && cap.available === true;
}

/** The project menu without the Functions entry unless the capability route said so. */
export function filterNavByFunctions<T extends { href: string }>(items: T[], state: 'loading' | 'available' | 'unavailable'): T[] {
  return items.filter((item) => item.href !== '/functions' || state === 'available');
}

/** The base the app reaches the API on, without a trailing slash. */
export function apiBase(env: string | undefined): string {
  return (env || 'https://api.basefyio.com').replace(/\/+$/, '');
}

/** `https://api.basefyio.com/functions/v1/<slug>`; the slug is a validated path segment. */
export function invocationUrl(base: string, slug: string): string {
  return `${base.replace(/\/+$/, '')}/functions/v1/${encodeURIComponent(slug)}`;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const RESERVED_SLUGS = new Set(['capability', 'secrets', 'versions', 'v1', 'usage', 'function-secrets']);

/** A message when the slug cannot be used, else null. */
export function slugProblem(slug: string): string | null {
  if (!slug) return 'Enter a name for the function.';
  if (!SLUG_RE.test(slug)) {
    return 'Use 1 to 63 characters: lower-case letters, digits, "-" and "_", starting with a letter or digit.';
  }
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved. Pick another name.`;
  return null;
}

export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const MAX_SECRET_VALUE_BYTES = 32 * 1024;
export const RESERVED_SECRET_PREFIXES = ['BASEFYIO_', 'BF_', 'SUPABASE_', 'DENO_'];

/** A message when the secret name or value cannot be saved, else null. */
export function secretProblem(name: string, value: string): string | null {
  if (!SECRET_NAME_RE.test(name)) {
    return 'A name has 1 to 64 characters: upper-case letters, digits and "_", not starting with a digit.';
  }
  const reserved = RESERVED_SECRET_PREFIXES.find((p) => name.startsWith(p));
  if (reserved) return `Names starting with ${reserved} are reserved for the platform.`;
  if (!value) return 'Enter a value.';
  if (new TextEncoder().encode(value).length > MAX_SECRET_VALUE_BYTES) {
    return `The value is larger than ${MAX_SECRET_VALUE_BYTES / 1024} KB.`;
  }
  return null;
}

/** Starter source for a function created in the editor. */
export function starterSource(): string {
  return [
    'Deno.serve(async (req: Request) => {',
    "  const { name = 'world' } = await req.json().catch(() => ({}));",
    '  return new Response(JSON.stringify({ message: `Hello ${name}!` }), {',
    "    headers: { 'Content-Type': 'application/json' },",
    '  });',
    '});',
    '',
  ].join('\n');
}

export function cliNewSnippet(slug = 'hello'): string {
  return `basefyio functions new ${slug}\nbasefyio functions deploy ${slug}`;
}

/** Append new lines to a tail: drops ones already shown (same id, or same ts and message) and keeps the last `cap`. */
export function mergeLogLines(current: FunctionLogLine[], incoming: FunctionLogLine[], cap = 1000): FunctionLogLine[] {
  if (incoming.length === 0) return current;
  const key = (l: FunctionLogLine) => l.id ?? `${l.ts}|${l.invocationId ?? ''}|${l.message}`;
  const seen = new Set(current.map(key));
  const added = incoming.filter((l) => !seen.has(key(l)));
  if (added.length === 0) return current;
  const next = current.concat(added);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** The `since` cursor of the next poll: the newest timestamp seen, else the previous cursor. */
export function nextSince(lines: FunctionLogLine[], previous: string | null): string | null {
  let best = previous;
  for (const l of lines) if (!best || l.ts > best) best = l.ts;
  return best;
}

/** Text colour per level; each pairs with the text label, so colour is never the only signal. */
export const LOG_LEVEL_CLASS: Record<LogLevel, string> = {
  debug: 'text-muted-foreground',
  info: 'text-info-text',
  log: 'text-foreground',
  warn: 'text-warning-text',
  error: 'text-danger-text',
};

export const INVOCATION_STATUS_TONE: Record<InvocationStatus, 'success' | 'danger' | 'warning'> = {
  ok: 'success',
  error: 'danger',
  timeout: 'warning',
  crashed: 'danger',
  rejected: 'warning',
};

/** "1.2 s", "340 ms", "—". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "12 of 1,000,000" for a limit, "12" when the limit is open. */
export function usageOf(used: number, limit: number | null | undefined): string {
  const n = (v: number) => v.toLocaleString('en-US');
  return limit == null ? n(used) : `${n(used)} of ${n(limit)}`;
}

/** Query string for the invocations list. */
export function invocationsQuery(opts: { limit?: number; before?: string | null; status?: 'ok' | 'error' | '' }): string {
  const q = new URLSearchParams();
  q.set('limit', String(opts.limit ?? 50));
  if (opts.before) q.set('before', opts.before);
  if (opts.status) q.set('status', opts.status);
  return `?${q.toString()}`;
}

export const MAX_EGRESS_HOSTS = 50;
const HOST_LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
export const EGRESS_PATTERN_RE = new RegExp(`^(\\*|(\\*\\.)?${HOST_LABEL}(\\.${HOST_LABEL})*)$`);

/** TCP grants the server offers (GET egress `tcp`): `available` false means host:port entries are refused. */
export interface EgressTcp {
  available: boolean;
  ports: number[];
}

export const MAIL_PORTS = [25, 465, 587, 2525];
const HOST_PORT_RE = new RegExp(`^(\\[[0-9a-f:.]+\\]|${HOST_LABEL}(\\.${HOST_LABEL})*):(?<port>\\d{1,5})$`);

/** True for a `host:port` grant (TCP to one port of one host), as opposed to a host pattern. */
export function isHostPortEntry(entry: string): boolean {
  return entry.startsWith('[') || /:\d*$/.test(entry);
}

/** A message when the egress pattern cannot be saved, else null. The server checks the same, and addresses too. */
export function egressPatternProblem(pattern: string, tcp?: EgressTcp | null): string | null {
  if (!pattern) return 'Enter a host.';
  if (pattern !== pattern.toLowerCase()) return 'Use lower-case letters.';
  if (isHostPortEntry(pattern)) {
    const m = HOST_PORT_RE.exec(pattern);
    if (!m || pattern.includes('*')) return 'Use an exact host and port such as db.example.com:5432 (no wildcard).';
    const port = Number(m.groups?.port);
    if (MAIL_PORTS.includes(port)) return `Port ${port} is a mail port and is never reachable; send mail through an HTTPS mail API.`;
    if (port === 80 || port === 443) return 'Ports 80 and 443 need no port: enter the host alone.';
    if (!tcp?.available) return 'Ports other than 80 and 443 are not available on this server.';
    if (!tcp.ports.includes(port)) return `Port ${port} is not allowed. Allowed ports: ${tcp.ports.join(', ')}.`;
    return null;
  }
  if (pattern.length > 253 || !EGRESS_PATTERN_RE.test(pattern)) {
    return 'Use a host such as api.example.com, a wildcard such as *.example.com, or * for any public host.';
  }
  return null;
}

/** Problems for a whole list (count, each entry, duplicates), else null. */
export function egressListProblem(hosts: string[], tcp?: EgressTcp | null): string | null {
  if (hosts.length > MAX_EGRESS_HOSTS) return `At most ${MAX_EGRESS_HOSTS} entries are allowed.`;
  for (const h of hosts) {
    const p = egressPatternProblem(h, tcp);
    if (p) return `"${h}": ${p}`;
  }
  if (new Set(hosts).size !== hosts.length) return 'The list has duplicate entries.';
  return null;
}

/** The functions database path (GET/PUT /functions/egress/database). */
export interface FunctionsDbPath {
  available: boolean;
  enabled: boolean;
  access: 'rls' | 'service' | null;
  role: string | null;
  maxConnections: number;
}

export interface FunctionSchedule {
  id: string;
  cron: string;
  payload: unknown | null;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: 'ok' | 'error' | 'timeout' | 'crashed' | 'skipped' | null;
  createdAt: string;
}

export const MAX_SCHEDULES_PER_FUNCTION = 10;

export const SCHEDULE_STATUS_TONE: Record<NonNullable<FunctionSchedule['lastStatus']>, 'success' | 'danger' | 'warning'> = {
  ok: 'success',
  error: 'danger',
  timeout: 'warning',
  crashed: 'danger',
  skipped: 'warning',
};

/** Parse the optional payload text: empty means no payload; otherwise it must be valid JSON. */
export function parsePayload(text: string): { ok: true; value: unknown | undefined } | { ok: false; message: string } {
  const t = text.trim();
  if (!t) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(t) };
  } catch {
    return { ok: false, message: 'The payload is not valid JSON.' };
  }
}

/** A light client check of a 5-field cron expression; the server is the authority. */
export function cronProblem(cron: string): string | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || !fields[0]) return 'Use 5 fields: minute hour day-of-month month day-of-week (UTC).';
  if (!fields.every((f) => /^[0-9A-Za-z*/,\-?]+$/.test(f))) return 'A field has characters a cron expression cannot use.';
  return null;
}

/** A short hint for common patterns, else null. */
export function cronHint(cron: string): string | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f;
  const rest = dom === '*' && mon === '*' && dow === '*';
  if (cron.trim() === '* * * * *') return 'every minute';
  let m = /^\*\/(\d+)$/.exec(min);
  if (m && hour === '*' && rest) return `every ${m[1]} minutes`;
  m = /^\*\/(\d+)$/.exec(hour);
  if (min === '0' && m && dom === '*' && mon === '*' && dow === '*') return `every ${m[1]} hours`;
  if (min === '0' && hour === '*' && rest) return 'every hour';
  if (/^\d+$/.test(min) && hour === '*' && rest) return `every hour at minute ${min}`;
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && rest) {
    return `every day at ${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  }
  return null;
}
