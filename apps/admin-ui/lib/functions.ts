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
  public: 'Anyone can call it without a key, at the project address (/api/p/<project id>/functions/v1/<name>) or on a custom domain. A call to the shared address /functions/v1/<name> still needs the project key to name the project. Use for webhooks from other services and check the signature in your code.',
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
  /** Highest line id returned (or the `after` that was sent); the live-tail cursor. */
  nextAfter?: string | null;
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

/** A log line's time of day (HH:MM:SS.mmm) in the viewer's time zone, or in `timeZone` when given (tests). */
export function formatLogTime(ts: string, timeZone?: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const parts = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}:${get('second')}.${get('fractionalSecond')}`;
}

/** The time zone label shown next to log times, such as "GMT+3" or "UTC". */
export function logTimeZoneLabel(at: Date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short', ...(timeZone ? { timeZone } : {}) }).formatToParts(at);
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? 'UTC';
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
  /** IANA time zone the cron fields are read in. */
  timezone: string;
  payload: unknown | null;
  enabled: boolean;
  /** Extra tries after a failed run (0 to 3). */
  maxRetries: number;
  attempt: number;
  retryAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: ScheduleStatus | null;
  lastError: string | null;
  createdAt: string;
}

export type ScheduleStatus = 'ok' | 'error' | 'timeout' | 'crashed' | 'skipped' | 'rejected' | 'deferred';

export const MAX_SCHEDULES_PER_FUNCTION = 10;

export const SCHEDULE_STATUS_TONE: Record<ScheduleStatus, 'success' | 'danger' | 'warning'> = {
  ok: 'success',
  error: 'danger',
  timeout: 'warning',
  crashed: 'danger',
  skipped: 'warning',
  rejected: 'warning',
  deferred: 'warning',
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
  if (fields.length !== 5 || !fields[0]) return 'Use 5 fields: minute hour day-of-month month day-of-week.';
  if (!fields.every((f) => /^[0-9A-Za-z*/,\-?]+$/.test(f))) return 'A field has characters a cron expression cannot use.';
  return null;
}

/** A short hint for common patterns, else null. */
export function cronHint(cron: string, timezone = 'UTC'): string | null {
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
    return `every day at ${hour.padStart(2, '0')}:${min.padStart(2, '0')} ${timezone}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Metrics

export type MetricsRange = '1h' | '24h' | '7d' | '14d';

export const METRICS_RANGES: Array<{ value: MetricsRange; label: string }> = [
  { value: '1h', label: 'Last hour' },
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '14d', label: '14 days' },
];

export interface MetricsPoint {
  t: string;
  calls: number;
  errors: number;
  rejected: number;
  coldStarts: number;
  p50Ms: number | null;
  p95Ms: number | null;
  avgCpuMs: number | null;
}

export interface FunctionMetrics {
  range: MetricsRange;
  bucketSeconds: number;
  from: string;
  to: string;
  totals: {
    calls: number;
    errors: number;
    serverErrors: number;
    rejected: number;
    coldStarts: number;
    p50Ms: number | null;
    p95Ms: number | null;
    avgCpuMs: number | null;
  };
  series: MetricsPoint[];
}

/**
 * The server leaves out buckets with no calls. Return one point per bucket from `from` to `to`
 * (bucket starts on multiples of bucketSeconds), zero calls and null durations where it sent nothing.
 */
export function fillMetricsSeries(m: Pick<FunctionMetrics, 'from' | 'to' | 'bucketSeconds' | 'series'>): MetricsPoint[] {
  const step = m.bucketSeconds * 1000;
  const fromMs = Date.parse(m.from);
  const toMs = Date.parse(m.to);
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
    return m.series.slice();
  }
  const byTime = new Map<number, MetricsPoint>();
  for (const p of m.series) byTime.set(Date.parse(p.t), p);
  const times = new Set<number>(byTime.keys());
  // Cap the grid so a bad response cannot allocate without bound.
  const first = Math.floor(fromMs / step) * step;
  for (let t = first, i = 0; t <= toMs && i < 5000; t += step, i++) times.add(t);
  return Array.from(times)
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)
    .map(
      (t) =>
        byTime.get(t) ?? {
          t: new Date(t).toISOString(),
          calls: 0,
          errors: 0,
          rejected: 0,
          coldStarts: 0,
          p50Ms: null,
          p95Ms: null,
          avgCpuMs: null,
        },
    );
}

/** Share of calls (0 to 100, one decimal) or null when there were no calls. */
export function ratePct(part: number, calls: number): number | null {
  if (!calls || calls <= 0) return null;
  return Math.round((part / calls) * 1000) / 10;
}

export function formatPct(pct: number | null): string {
  return pct == null ? '—' : `${pct}%`;
}

/** Axis label for a bucket start: time of day for short ranges, the date for long ones. */
export function bucketLabel(iso: string, range: MetricsRange): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (range === '1h' || range === '24h') {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** One plain sentence per chart for screen readers. */
export function metricsSummaryText(m: FunctionMetrics): { calls: string; duration: string; cpu: string } {
  const t = m.totals;
  const n = (v: number) => v.toLocaleString('en-US');
  const rate = formatPct(ratePct(t.errors, t.calls));
  return {
    calls: `${n(t.calls)} calls in this period, ${n(t.errors)} failed (${rate}), ${n(t.rejected)} rejected before the code ran.`,
    duration: `Median duration ${formatDuration(t.p50Ms)}, 95th percentile ${formatDuration(t.p95Ms)}.`,
    cpu: `${n(t.coldStarts)} cold starts, average CPU time ${formatDuration(t.avgCpuMs)}.`,
  };
}

// ---------------------------------------------------------------------------
// Logs filter and live tail

export const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'log', 'warn', 'error'];
export const LOG_SEARCH_MAX = 200;

export interface LogsQueryOptions {
  since?: string | null;
  after?: string | null;
  level?: string[];
  q?: string;
  limit?: number;
  invocationId?: string;
}

/** Levels worth sending: none or all five selected means no filter. Order follows LOG_LEVELS. */
export function levelFilterParam(levels: string[] | undefined): string | null {
  if (!levels || levels.length === 0) return null;
  const picked = LOG_LEVELS.filter((l) => levels.includes(l));
  if (picked.length === 0 || picked.length === LOG_LEVELS.length) return null;
  return picked.join(',');
}

/** Trimmed search text capped at the server limit. */
export function normalizeLogSearch(q: string | undefined): string {
  return (q ?? '').trim().slice(0, LOG_SEARCH_MAX);
}

/** Query string (without "?") of the logs route. With `after`, `since` is left out: the server uses its own window. */
export function logsQuery(opts: LogsQueryOptions = {}): string {
  const q = new URLSearchParams();
  q.set('limit', String(opts.limit ?? 200));
  if (opts.after) q.set('after', opts.after);
  else if (opts.since) q.set('since', opts.since);
  if (opts.invocationId) q.set('invocationId', opts.invocationId);
  const level = levelFilterParam(opts.level);
  if (level) q.set('level', level);
  const text = normalizeLogSearch(opts.q);
  if (text) q.set('q', text);
  return q.toString();
}

/** Compare two digit-string ids without losing precision. */
export function compareLogIds(a: string, b: string): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The `after` cursor of the next poll: the server's nextAfter, else the highest id seen, else the previous cursor. */
export function nextAfterCursor(page: Pick<LogsPage, 'items' | 'nextAfter'>, previous: string | null): string | null {
  if (page.nextAfter && /^\d+$/.test(page.nextAfter)) {
    return previous && compareLogIds(previous, page.nextAfter) > 0 ? previous : page.nextAfter;
  }
  let best = previous;
  for (const l of page.items) {
    if (l.id && /^\d+$/.test(l.id) && (!best || compareLogIds(l.id, best) > 0)) best = l.id;
  }
  return best;
}

/** The first load of a filter set looks one hour back. */
export function logsSinceHour(now = Date.now()): string {
  return new Date(now - 3_600_000).toISOString();
}

// ---------------------------------------------------------------------------
// Schedules: time zone and retries

export const MAX_SCHEDULE_RETRIES = 3;

export function isKnownTimeZone(tz: string): boolean {
  if (!tz || tz.trim() !== tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Time zones for the picker: UTC first, then the browser's list. */
export function timeZoneOptions(): string[] {
  let all: string[] = [];
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) all = fn.call(Intl, 'timeZone');
  } catch {
    all = [];
  }
  return ['UTC', ...all.filter((z) => z !== 'UTC')];
}

/** "retry at <time> (attempt n of m)" while a retry is pending, else null. */
export function retryNote(s: Pick<FunctionSchedule, 'retryAt' | 'attempt' | 'maxRetries'>, formatTime: (iso: string) => string): string | null {
  if (!s.retryAt) return null;
  return `retry at ${formatTime(s.retryAt)} (attempt ${Math.min(s.attempt + 1, s.maxRetries + 1)} of ${s.maxRetries + 1})`;
}

/** One line of text cut to `max` characters with an ellipsis. */
export function shortenText(text: string, max = 80): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

// ---------------------------------------------------------------------------
// Alerts

export const ALERT_MAX_EMAILS = 5;

export interface AlertSettings {
  notifyOwners: boolean;
  emails: string[];
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  errorRate: { enabled: boolean; thresholdPct: number; minCalls: number };
  failedSchedules: boolean;
  quota: boolean;
  updatedAt: string | null;
}

export type AlertSettingsUpdate = {
  notifyOwners?: boolean;
  emails?: string[];
  webhookUrl?: string | null;
  errorRate?: { enabled?: boolean; thresholdPct?: number; minCalls?: number };
  failedSchedules?: boolean;
  quota?: boolean;
};

export interface AlertTestResult {
  emails: number;
  webhook: { status: number | null; error: string | null } | null;
}

export interface ScheduleInput {
  cron?: string;
  timezone?: string;
  maxRetries?: number;
  payload?: unknown;
  enabled?: boolean;
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Split pasted text on commas, semicolons, spaces and new lines; lower-case and drop duplicates. */
export function parseEmailList(text: string): { emails: string[]; problem: string | null } {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const e = part.trim().toLowerCase();
    if (!e || seen.has(e)) continue;
    seen.add(e);
    emails.push(e);
  }
  const bad = emails.find((e) => !EMAIL_RE.test(e) || e.length > 254);
  if (bad) return { emails, problem: `"${bad}" is not a valid email address.` };
  if (emails.length > ALERT_MAX_EMAILS) return { emails, problem: `Add at most ${ALERT_MAX_EMAILS} extra addresses.` };
  return { emails, problem: null };
}

/** Empty is fine (no webhook). Otherwise an https URL with a host and no credentials. */
export function webhookUrlProblem(url: string): string | null {
  const v = url.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return 'Enter a full URL such as https://example.com/hook.';
  }
  if (u.protocol !== 'https:') return 'The webhook URL must start with https://.';
  if (u.username || u.password) return 'Leave the user name and password out of the URL.';
  if (v.length > 2000) return 'The URL is too long.';
  return null;
}

export function thresholdProblem(value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > 100) return 'The threshold is a whole number from 1 to 100.';
  return null;
}

export function minCallsProblem(value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > 10_000) return 'The minimum number of calls is a whole number from 1 to 10,000.';
  return null;
}

/** Message for the error codes the alert routes return, falling back to the server text. */
export function alertErrorMessage(e: { code?: string; message?: string } | null | undefined, fallback: string): string {
  switch (e?.code) {
    case 'INVALID_EMAIL':
      return 'One of the email addresses is not valid.';
    case 'INVALID_WEBHOOK_URL':
      return 'The webhook URL is not valid. It must be a public https address.';
    case 'INVALID_THRESHOLD':
      return 'The threshold or the minimum number of calls is out of range.';
    default:
      return e?.message || fallback;
  }
}
