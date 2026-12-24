import { HttpException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { gzipSync } from 'zlib';
import { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
// Types only: mcp-tools.ts imports this file, so a value import back would be a cycle.
import type { McpToolDefinition } from './mcp-tools';
import type { EdgeFunctionsService, EdgeFunctionVersionView, EdgeFunctionView } from '../edge-functions/edge-functions.service';
import type { FunctionSecretsService } from '../edge-functions/function-secrets.service';
import type { FunctionsInsightsService } from '../edge-functions/functions-insights.service';
import type { FunctionSchedulesService, ScheduleView } from '../edge-functions/function-schedules.service';
import type { FunctionTriggersService, TriggerView } from '../edge-functions/function-triggers.service';
import type { EventView } from '../edge-functions/function-events.service';
import { AUTH_MODES, FUNCTION_SLUG_RE, MAX_SECRETS_PER_PROJECT, MAX_SECRET_VALUE_BYTES, SECRET_NAME_RE } from '../edge-functions/edge-functions.constants';
import { ArchiveError, packFunctionFiles } from '../edge-functions/function-archive';
import { TRIGGER_SOURCES } from '../edge-functions/function-triggers.constants';
import type { McpInvokeRequest, McpInvokeResult } from './mcp-functions-invoke';

/**
 * Functions tools of the MCP server. Each one calls the service behind the matching REST route with the token
 * owner's id and `via: 'token'`, so the four Functions gates (404 while the server switch or kill flag is off, 403
 * while the project switch, a suspension or the plan says no), the team role check and the service's own audit
 * rows apply unchanged. The scopes mirror the routes (functions-api.md, "Authentication and scopes"): reads
 * `functions:read`; anything that puts code in place or makes it run with the service key `functions:write` +
 * `secrets:write` (RUNS_CODE_SCOPES); removals `functions:write`; secrets `secrets:*` together with `functions:*`.
 *
 * Answers are allowlisted and clipped: never a secret value, an object key, a signed URL or a project key.
 */

export interface McpFunctionsDeps {
  functions: EdgeFunctionsService;
  secrets: FunctionSecretsService;
  insights: FunctionsInsightsService;
  schedules: FunctionSchedulesService;
  triggers: FunctionTriggersService;
  /** One call through the public invocation path with the project's own key (mcp-functions-invoke.ts). */
  invoke: (req: McpInvokeRequest) => Promise<McpInvokeResult>;
}

/** Decoded bytes a deploy through MCP may carry, all files together. */
export const MCP_DEPLOY_MAX_BYTES = 2 * 1024 * 1024;
/** Files a deploy through MCP may carry. */
export const MCP_DEPLOY_MAX_FILES = 200;
/** Characters of one build log, log line, error or payload kept in an answer. */
const LOG_CHARS = 4000;
const LINE_CHARS = 2000;
const ERROR_CHARS = 500;
const PAYLOAD_CHARS = 2000;

const RUNS_CODE: readonly string[] = ['secrets:write'];

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const ADD: ToolAnnotations = { ...WRITE, destructiveHint: false };

const projectId = z.string().uuid().describe('Project id (a UUID), as returned by list_projects.');
const slug = z
  .string()
  .regex(FUNCTION_SLUG_RE, 'a function name is 1-63 lower-case letters, digits, "-" and "_"')
  .describe('Function name (its URL slug), as returned by list_functions.');
const uuid = (what: string) => z.string().uuid().describe(what);

/** A long text cut to `n` characters, saying so. */
function clip(text: unknown, n: number): string | null {
  if (text === null || text === undefined) return null;
  const s = String(text);
  return s.length > n ? `${s.slice(0, n)}… [cut: ${s.length} characters]` : s;
}

/** A JSON value kept whole when small, else replaced by its size and a preview. */
function clipJson(v: unknown, n: number): unknown {
  if (v === null || v === undefined) return v ?? null;
  const text = JSON.stringify(v) ?? '';
  return text.length <= n ? v : { truncated: true, characters: text.length, preview: text.slice(0, Math.min(n, 500)) };
}

function fnView(f: EdgeFunctionView) {
  return {
    slug: f.slug,
    name: f.name,
    authMode: f.authMode,
    enabled: f.enabled,
    activeVersion: f.activeVersion,
    path: f.path,
    cors: f.cors,
    rateLimit: f.rateLimit,
    redirectSchemes: f.redirectSchemes,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  };
}

function versionView(v: EdgeFunctionVersionView, logChars: number) {
  return {
    number: v.number,
    status: v.status,
    active: v.active,
    entrypoint: v.entrypoint,
    fileCount: v.fileCount,
    unpackedSize: v.unpackedSize,
    sourceSha256: v.sourceSha256,
    createdAt: v.createdAt,
    builtAt: v.builtAt,
    buildLog: clip(v.buildLog, logChars),
  };
}

function scheduleView(s: ScheduleView) {
  return { ...s, payload: clipJson(s.payload, PAYLOAD_CHARS), lastError: clip(s.lastError, ERROR_CHARS) };
}

function triggerView(t: TriggerView) {
  return { ...t, stateReason: clip(t.stateReason, ERROR_CHARS) };
}

function eventView(e: EventView) {
  return { ...e, lastError: clip(e.lastError, ERROR_CHARS), data: clipJson(e.data, PAYLOAD_CHARS) };
}

/** An archive refusal as the deploy route answers it: 413 for size, 400 for the rest, with its code. */
function archiveHttp(err: unknown): never {
  if (err instanceof ArchiveError) throw new HttpException({ statusCode: err.status, code: err.code, message: err.message }, err.status);
  throw err;
}

const fileInput = z.object({
  path: z.string().min(1).max(255).describe('Path inside the function, e.g. "index.ts" or "lib/util.ts". Relative; no "..".'),
  content: z.string().max(4 * 1024 * 1024).describe('The file content.'),
  encoding: z.enum(['utf8', 'base64']).optional().describe('How content is written: utf8 (default) or base64 for binary files.'),
});

/** The files as bytes, within the MCP caps; paths are checked again by packFunctionFiles and by the deploy. */
export function decodeDeployFiles(files: Array<z.infer<typeof fileInput>>): Array<{ path: string; content: Buffer }> {
  let total = 0;
  return files.map((f) => {
    let content: Buffer;
    if (f.encoding === 'base64') {
      const clean = f.content.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
        throw new BadRequestException(`${JSON.stringify(f.path)} is not valid base64.`);
      }
      content = Buffer.from(clean, 'base64');
    } else {
      content = Buffer.from(f.content, 'utf8');
    }
    total += content.length;
    if (total > MCP_DEPLOY_MAX_BYTES) {
      throw new HttpException(
        { statusCode: 413, code: 'ARCHIVE_TOO_LARGE', message: `The files add up to more than ${MCP_DEPLOY_MAX_BYTES} bytes; deploy larger functions with the CLI.`, details: { max: MCP_DEPLOY_MAX_BYTES } },
        413,
      );
    }
    return { path: f.path, content };
  });
}

export const FUNCTIONS_TOOLS: McpToolDefinition[] = [
  // ── Functions and versions ────────────────────────────────────────────────
  {
    name: 'list_functions',
    title: 'List functions',
    scope: 'functions:read',
    description:
      "List a project's functions: name, display name, auth mode (key, user or public), enabled, active version and invocation path. Functions must be enabled for the project; otherwise the call says why.",
    input: { projectId },
    annotations: READ,
    run: async (args, c) => (await c.deps.fn.functions.list(args.projectId, c.userId)).map(fnView),
  },
  {
    name: 'get_function',
    title: 'Get a function and its versions',
    scope: 'functions:read',
    description:
      'Get one function and its stored versions (newest first, at most 10): number, status (BUILDING, READY, FAILED), whether it is active, entrypoint, size, checksum and the build log.',
    input: { projectId, slug },
    annotations: READ,
    run: async (args, c) => {
      const [fn, versions] = await Promise.all([
        c.deps.fn.functions.get(args.projectId, args.slug, c.userId),
        c.deps.fn.functions.versions(args.projectId, args.slug, c.userId),
      ]);
      return { function: fnView(fn), versions: versions.map((v, i) => versionView(v, i === 0 ? LOG_CHARS : ERROR_CHARS)) };
    },
  },
  {
    name: 'deploy_function',
    title: 'Deploy a function',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description: `Deploy source files as a new version of a function, creating the function on its first deploy. Give every file with a relative path; the entrypoint is index.ts (or index.js, index.mjs, index.tsx, index.jsx) at the root. At most ${MCP_DEPLOY_MAX_FILES} files and ${MCP_DEPLOY_MAX_BYTES / 1024 / 1024} MB in all; use the CLI for larger functions. The version is built and, when READY, made active unless activate is false. The deployed code runs with the project's service key and every function secret. Answers with the function and the new version, including its build log.`,
    input: {
      projectId,
      slug,
      files: z.array(fileInput).min(1).max(MCP_DEPLOY_MAX_FILES).describe('The function\'s files, e.g. [{"path": "index.ts", "content": "Deno.serve(() => new Response(\\"ok\\"))"}].'),
      activate: z.boolean().optional().describe('Make the new version active once it is READY. Default true.'),
      authMode: z.enum(AUTH_MODES).optional().describe('Who may call it: key (any project key, the default for a new function), user (a signed-in user) or public (anyone).'),
      name: z.string().min(1).max(120).optional().describe('Display name; defaults to the slug for a new function.'),
    },
    annotations: { ...WRITE, destructiveHint: false },
    run: async (args, c) => {
      const files = decodeDeployFiles(args.files);
      // Gates and access first, as the route does before it reads an upload.
      await c.deps.fn.functions.assertCanDeploy(args.projectId, c.userId);
      let archive: Buffer;
      try {
        archive = gzipSync(packFunctionFiles(files));
      } catch (err) {
        archiveHttp(err);
      }
      const release = await c.deps.fn.functions.acquireDeploySlot(args.projectId);
      try {
        const out = await c.deps.fn.functions.deploy(
          args.projectId,
          args.slug,
          archive,
          { activate: args.activate !== false, authMode: args.authMode, name: args.name },
          c.userId,
          'token',
        );
        return { function: fnView(out.function), version: versionView(out.version, LOG_CHARS) };
      } finally {
        await release();
      }
    },
  },
  {
    name: 'activate_function_version',
    title: 'Activate a function version',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description:
      'Make one of the stored READY versions the one that runs, at once. This is how a rollback is done: activate an earlier version number from get_function.',
    input: { projectId, slug, version: z.number().int().min(1).describe('Version number from get_function.') },
    annotations: { ...WRITE, idempotentHint: true },
    run: async (args, c) => fnView(await c.deps.fn.functions.activate(args.projectId, args.slug, args.version, c.userId, 'token')),
  },
  {
    name: 'delete_function',
    title: 'Delete a function',
    scope: 'functions:write',
    description:
      'Delete a function: it stops answering at once, its schedules are removed and every stored version is purged. There is no undo; deploying the same name again starts a new function.',
    input: { projectId, slug },
    annotations: WRITE,
    run: (args, c) => c.deps.fn.functions.remove(args.projectId, args.slug, c.userId, 'token'),
  },
  {
    name: 'invoke_function',
    title: 'Call a function',
    scope: 'functions:write',
    description:
      `Call a deployed function through its public path, as an app would, and return its status, a few headers and the body (at most 32 KB is read; a longer answer says it was cut). key "anon" (default) calls with the project's anon key, which is enough for "key" and "public" functions; key "service" calls as the service role, which "user" functions accept too, and also needs the secrets:read permission. The call counts toward the month's quota and appears in the call history. relayError is set when the platform answered instead of the function (for example function_not_found or rate_limited).`,
    input: {
      projectId,
      slug,
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional().describe('HTTP method. Default POST.'),
      path: z.string().max(512).optional().describe('Sub-path after the function name, e.g. "/items/42".'),
      query: z.record(z.string(), z.string().max(1024)).optional().describe('Query string parameters.'),
      headers: z.record(z.string(), z.string().max(1024)).optional().describe('Extra request headers (at most 20). Credentials and routing headers are set by the platform and refused here.'),
      body: z.unknown().optional().describe('Request body: a string is sent as text, anything else as JSON. At most 256 KB.'),
      key: z.enum(['anon', 'service']).optional().describe('Which project key to call with. Default anon.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: async (args, c) => {
      const key = args.key === 'service' ? 'service' : 'anon';
      // Gates, membership and that the function exists, the same answer as the routes when one is closed.
      await c.deps.fn.functions.get(args.projectId, args.slug, c.userId);
      if (key === 'service') {
        if (!c.scopes.includes('secrets:read')) {
          throw new ForbiddenException('Calling with the service key needs the secrets:read permission as well.');
        }
        // The role that may change the function's code may also call it with the key that code holds.
        await c.deps.fn.functions.assertCanDeploy(args.projectId, c.userId);
      }
      return c.deps.fn.invoke({
        projectId: args.projectId,
        slug: args.slug,
        key,
        method: args.method ?? 'POST',
        path: args.path,
        query: args.query,
        headers: args.headers,
        body: args.body,
      });
    },
  },

  // ── Logs, metrics, calls ──────────────────────────────────────────────────
  {
    name: 'get_function_logs',
    title: 'Read function logs',
    scope: 'functions:read',
    description:
      'Read the log lines of a function, oldest first: time, level, invocation id and message (long lines are cut). Default: the last hour, 100 lines. Logs are kept 7 days.',
    input: {
      projectId,
      slug,
      level: z.array(z.enum(['debug', 'info', 'log', 'warn', 'error'])).max(5).optional().describe('Only these levels, e.g. ["error", "warn"].'),
      search: z.string().max(200).optional().describe('Case-insensitive text to look for in the message.'),
      since: z.string().datetime({ offset: true }).optional().describe('ISO time to start from. Default one hour ago.'),
      invocationId: z.string().uuid().optional().describe('Only the lines of one call.'),
      limit: z.number().int().min(1).max(200).optional().describe('Lines, 1-200. Default 100.'),
    },
    annotations: READ,
    run: async (args, c) => {
      const out = await c.deps.fn.insights.logs(
        args.projectId,
        args.slug,
        {
          level: args.level?.length ? args.level.join(',') : undefined,
          q: args.search,
          since: args.since,
          invocationId: args.invocationId,
          limit: args.limit ?? 100,
        },
        c.userId,
      );
      return {
        items: out.items.map((l: any) => ({ ts: l.ts, level: l.level, invocationId: l.invocationId, message: clip(l.message, LINE_CHARS) })),
        droppedToday: out.dropped,
      };
    },
  },
  {
    name: 'get_function_metrics',
    title: 'Read function metrics',
    scope: 'functions:read',
    description:
      'Calls, errors, server errors, rejected calls, cold starts, p50 / p95 duration and average CPU of a function over a range (1h, 24h, 7d or 14d), as totals and a time series.',
    input: { projectId, slug, range: z.enum(['1h', '24h', '7d', '14d']).optional().describe('Time range. Default 24h.') },
    annotations: READ,
    run: (args, c) => c.deps.fn.insights.metrics(args.projectId, args.slug, args.range ?? '24h', c.userId),
  },
  {
    name: 'list_function_invocations',
    title: 'List function calls',
    scope: 'functions:read',
    description:
      'The call history of a function, newest first: id, status, HTTP status, duration, CPU, trigger (http, cron, event, async), start time and error. Page with `before` (nextBefore of the previous answer). Pass invocationId to read one call with its log lines instead. Calls are kept 14 days.',
    input: {
      projectId,
      slug,
      status: z.enum(['ok', 'error']).optional().describe('Only successful or only failed calls.'),
      before: z.string().datetime({ offset: true }).optional().describe('ISO time: calls started before it.'),
      limit: z.number().int().min(1).max(100).optional().describe('Calls, 1-100. Default 25.'),
      invocationId: z.string().uuid().optional().describe('Read this one call and its log lines.'),
    },
    annotations: READ,
    run: async (args, c) => {
      if (args.invocationId) {
        const inv: any = await c.deps.fn.insights.get(args.projectId, args.slug, args.invocationId, c.userId);
        const logs = (inv.logs ?? []) as Array<{ ts: string; level: string; message: string }>;
        return {
          ...inv,
          error: clip(inv.error, ERROR_CHARS),
          logs: logs.slice(0, 200).map((l) => ({ ...l, message: clip(l.message, LINE_CHARS) })),
          logsCut: logs.length > 200,
        };
      }
      const out = await c.deps.fn.insights.list(
        args.projectId,
        args.slug,
        { status: args.status, before: args.before, limit: args.limit ?? 25 },
        c.userId,
      );
      return { items: out.items.map((i: any) => ({ ...i, error: clip(i.error, ERROR_CHARS) })), nextBefore: out.nextBefore };
    },
  },

  // ── Secrets ───────────────────────────────────────────────────────────────
  {
    name: 'list_function_secrets',
    title: 'List function secrets',
    scope: 'functions:read',
    alsoRequires: ['secrets:read'],
    description:
      "List the names of a project's function secrets with a digest of each value (to tell whether two values match) and when they changed. Values are never returned, by this or any other tool.",
    input: { projectId },
    annotations: READ,
    run: async (args, c) =>
      (await c.deps.fn.secrets.list(args.projectId, c.userId)).map((s) => ({ name: s.name, digest: s.digest, createdAt: s.createdAt, updatedAt: s.updatedAt })),
  },
  {
    name: 'set_function_secrets',
    title: 'Set function secrets',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description: `Create or replace function secrets, which every function of the project reads from its environment. Names: upper-case letters, digits and "_" (not starting with a digit; BASEFYIO_, BF_ and some system prefixes are reserved). At most ${MAX_SECRETS_PER_PROJECT} per project, ${MAX_SECRET_VALUE_BYTES / 1024} KB per value. Answers with names and digests only; a value is never shown again.`,
    input: {
      projectId,
      secrets: z
        .record(z.string(), z.string().max(MAX_SECRET_VALUE_BYTES))
        .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= MAX_SECRETS_PER_PROJECT, `give 1 to ${MAX_SECRETS_PER_PROJECT} secrets`)
        .refine((v) => Object.keys(v).every((k) => SECRET_NAME_RE.test(k)), 'secret names are upper-case letters, digits and "_"')
        .describe('Name to value, e.g. {"STRIPE_KEY": "..."}.'),
    },
    annotations: { ...WRITE, idempotentHint: true },
    run: async (args, c) =>
      (await c.deps.fn.secrets.upsert(args.projectId, { secrets: args.secrets }, c.userId, 'token')).map((s) => ({ name: s.name, digest: s.digest, updatedAt: s.updatedAt })),
  },
  {
    name: 'unset_function_secret',
    title: 'Remove a function secret',
    scope: 'functions:write',
    alsoRequires: ['secrets:write'],
    description: 'Remove one function secret. Functions stop seeing it from their next start. There is no undo.',
    input: { projectId, name: z.string().regex(SECRET_NAME_RE).describe('Secret name from list_function_secrets.') },
    annotations: WRITE,
    run: (args, c) => c.deps.fn.secrets.remove(args.projectId, args.name, c.userId, 'token'),
  },

  // ── Schedules ─────────────────────────────────────────────────────────────
  {
    name: 'list_function_schedules',
    title: 'List function schedules',
    scope: 'functions:read',
    description: 'List the cron schedules of a function: id, cron, time zone, payload, enabled, retries, next and last run and its outcome.',
    input: { projectId, slug },
    annotations: READ,
    run: async (args, c) => (await c.deps.fn.schedules.list(args.projectId, args.slug, c.userId)).map(scheduleView),
  },
  {
    name: 'create_function_schedule',
    title: 'Create a function schedule',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description:
      'Run a function on a cron schedule (5 fields, e.g. "*/15 * * * *"), as the service role, with an optional JSON payload as the POST body. The plan sets the shortest interval. At most 10 schedules per function.',
    input: {
      projectId,
      slug,
      cron: z.string().min(1).max(120).describe('Cron expression with 5 fields, e.g. "0 3 * * *".'),
      timezone: z.string().max(64).optional().describe('IANA time zone, e.g. "Europe/Istanbul". Default UTC.'),
      payload: z.unknown().optional().describe('JSON sent as the body of each run (at most 64 KB).'),
      maxRetries: z.number().int().min(0).max(3).optional().describe('Retries of a failed run, 0-3. Default 0.'),
      enabled: z.boolean().optional().describe('Default true.'),
    },
    annotations: ADD,
    run: async (args, c) =>
      scheduleView(
        await c.deps.fn.schedules.create(
          args.projectId,
          args.slug,
          { cron: args.cron, timezone: args.timezone, payload: args.payload, maxRetries: args.maxRetries, enabled: args.enabled },
          c.userId,
        ),
      ),
  },
  {
    name: 'update_function_schedule',
    title: 'Change a function schedule',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description: 'Change a schedule: cron, time zone, payload, retries or enabled. Fields left out keep their value; a pending retry is dropped.',
    input: {
      projectId,
      slug,
      scheduleId: uuid('Schedule id from list_function_schedules.'),
      cron: z.string().min(1).max(120).optional().describe('New cron expression.'),
      timezone: z.string().max(64).optional().describe('New IANA time zone.'),
      payload: z.unknown().optional().describe('New JSON payload; null removes it.'),
      maxRetries: z.number().int().min(0).max(3).optional().describe('Retries of a failed run, 0-3.'),
      enabled: z.boolean().optional().describe('Switch the schedule on or off.'),
    },
    annotations: { ...WRITE, idempotentHint: true },
    run: async (args, c) => {
      const body: Record<string, unknown> = {};
      for (const k of ['cron', 'timezone', 'maxRetries', 'enabled'] as const) if (args[k] !== undefined) body[k] = args[k];
      if ('payload' in args) body.payload = args.payload;
      return scheduleView(await c.deps.fn.schedules.update(args.projectId, args.slug, args.scheduleId, body, c.userId));
    },
  },
  {
    name: 'run_function_schedule',
    title: 'Run a function schedule now',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description:
      'Run a schedule once now, in the background, with its payload. The outcome shows on the schedule (list_function_schedules) and in the call history. Refused while the previous run is still going.',
    input: { projectId, slug, scheduleId: uuid('Schedule id from list_function_schedules.') },
    annotations: { ...WRITE, openWorldHint: true },
    run: (args, c) => c.deps.fn.schedules.runNow(args.projectId, args.slug, args.scheduleId, c.userId),
  },
  {
    name: 'delete_function_schedule',
    title: 'Delete a function schedule',
    scope: 'functions:write',
    description: 'Delete a schedule; it does not run again. There is no undo.',
    input: { projectId, slug, scheduleId: uuid('Schedule id from list_function_schedules.') },
    annotations: WRITE,
    run: (args, c) => c.deps.fn.schedules.remove(args.projectId, args.slug, args.scheduleId, c.userId),
  },

  // ── Triggers and events ───────────────────────────────────────────────────
  {
    name: 'list_function_triggers',
    title: 'List function triggers',
    scope: 'functions:read',
    description:
      'List the event triggers of a function: source (database, storage, auth), events, table or bucket, state, attempts and when the last event arrived.',
    input: { projectId, slug },
    annotations: READ,
    run: async (args, c) => (await c.deps.fn.triggers.list(args.projectId, args.slug, c.userId)).map(triggerView),
  },
  {
    name: 'add_function_trigger',
    title: 'Add a function trigger',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description:
      'Call a function on events, as the service role, with retries. database: insert, update, delete on one table (installs a trigger on that table). storage: object.created, object.deleted, optionally in one bucket. auth: user.created, user.signed_in, user.deleted. Without events, every event of the source is sent.',
    input: {
      projectId,
      slug,
      source: z.enum(TRIGGER_SOURCES).describe('database, storage or auth.'),
      events: z.array(z.string().max(32)).max(3).optional().describe('Events of the source, e.g. ["insert", "update"].'),
      table: z.string().min(1).max(63).optional().describe('database: the table name.'),
      schema: z.string().min(1).max(63).optional().describe('database: the table\'s schema. Default public.'),
      bucket: z.string().min(1).max(63).optional().describe('storage: only objects of this bucket.'),
      maxAttempts: z.number().int().min(1).max(10).optional().describe('Delivery attempts per event, 1-10. Default 5.'),
      enabled: z.boolean().optional().describe('Default true.'),
    },
    annotations: ADD,
    run: async (args, c) => {
      const body: Record<string, unknown> = { source: args.source };
      for (const k of ['events', 'table', 'schema', 'bucket', 'maxAttempts', 'enabled'] as const) if (args[k] !== undefined) body[k] = args[k];
      return triggerView(await c.deps.fn.triggers.create(args.projectId, args.slug, body, c.userId, 'token'));
    },
  },
  {
    name: 'remove_function_trigger',
    title: 'Remove a function trigger',
    scope: 'functions:write',
    description: 'Remove a trigger (and, for a database trigger, the trigger on the table) together with its queued events. There is no undo.',
    input: { projectId, slug, triggerId: uuid('Trigger id from list_function_triggers.') },
    annotations: WRITE,
    run: (args, c) => c.deps.fn.triggers.remove(args.projectId, args.slug, args.triggerId, c.userId, 'token'),
  },
  {
    name: 'list_function_events',
    title: 'List function events',
    scope: 'functions:read',
    description:
      "The deliveries of a function's triggers and asynchronous calls, newest first: type, status (pending, running, delivered, failed, dead), attempts, last HTTP status and error, and the event data (large data is cut). status \"dead\" lists the dead letters.",
    input: {
      projectId,
      slug,
      status: z.enum(['pending', 'running', 'delivered', 'failed', 'dead']).optional().describe('Only events in this state.'),
      triggerId: z.string().uuid().optional().describe('Only events of this trigger.'),
      before: z.string().max(64).optional().describe('Paging cursor: createdAt of the last event of the previous page.'),
      limit: z.number().int().min(1).max(100).optional().describe('Events, 1-100. Default 25.'),
    },
    annotations: READ,
    run: async (args, c) =>
      (
        await c.deps.fn.triggers.listEvents(
          args.projectId,
          args.slug,
          { status: args.status, trigger: args.triggerId, before: args.before, limit: args.limit ?? 25 },
          c.userId,
        )
      ).map(eventView),
  },
  {
    name: 'retry_function_events',
    title: 'Run function events again',
    scope: 'functions:write',
    alsoRequires: RUNS_CODE,
    description: 'Run events again: one finished event by eventId, or every dead event of the function with allDead true (500 at most per call).',
    input: {
      projectId,
      slug,
      eventId: z.string().uuid().optional().describe('Event id from list_function_events.'),
      allDead: z.boolean().optional().describe('Run every dead event of the function again.'),
    },
    annotations: { ...WRITE, openWorldHint: true },
    run: (args, c) => {
      if (!!args.eventId === (args.allDead === true)) throw new BadRequestException('Give either eventId or allDead: true.');
      return c.deps.fn.triggers.retry(args.projectId, args.slug, args.eventId ?? 'dead', c.userId, 'token');
    },
  },
];
