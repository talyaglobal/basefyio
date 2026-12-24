import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { validateSlug } from './edge-functions.service';
import { FunctionLimitsService } from './function-limits';
import { FunctionsGatewayService } from './functions-gateway.service';
import { FunctionAlertsService } from './function-alerts.service';
import { auditFunctions } from './functions-audit';
import { coded } from '../../common/errors/coded';
import { codeBeside, functionErrorCode } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

// cron-parser is a CommonJS module; require() avoids esModuleInterop issues (as in flows.service.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseExpression } = require('cron-parser') as typeof import('cron-parser');

export const MAX_SCHEDULES_PER_FUNCTION = 10;
/** Schedules one project may have in all (M1). */
export const MAX_SCHEDULES_PER_PROJECT = 100;
const RELEASE_IF_OWNER = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0";
export const MAX_SCHEDULE_PAYLOAD_BYTES = 64 * 1024;
/** Due schedules one tick starts at most; the rest wait for the next minute. */
export const SCHEDULES_PER_TICK = 100;
/** Runs one project may start in one tick (N5): one project's many schedules cannot take every slot. */
export const SCHEDULES_PER_PROJECT_PER_TICK = 10;
/** Due rows one tick reads (at most SCHEDULES_PER_PROJECT_PER_TICK of each project). */
const TICK_READ = 1000;

/** Retries after a failed run: at most this many, 1, 2 and 4 minutes apart. */
export const MAX_SCHEDULE_RETRIES = 3;
const RETRY_BASE_MS = 60_000;

export interface ScheduleView {
  id: string;
  cron: string;
  timezone: string;
  payload: unknown | null;
  enabled: boolean;
  maxRetries: number;
  attempt: number;
  retryAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  lastErrorCode?: TextCode;
  createdAt: string;
}

/** Outcome of one run as the gateway reports it. */
export interface RunOutcome {
  status: string;
  httpStatus: number | null;
  error?: string;
}

/**
 * Whether a failed run is worth another try: a 5xx answer, a timeout, a crash, or the runtime / capacity being
 * unavailable (503). The function's own 4xx answers and refusals such as the quota are not: a retry gives the same.
 */
export function isRetryable(out: RunOutcome): boolean {
  if (out.status === 'timeout' || out.status === 'crashed') return true;
  if (out.status === 'error') return out.httpStatus === null || out.httpStatus >= 500;
  if (out.status === 'rejected') return out.httpStatus === 503;
  return false;
}

/** A run that did not succeed and was not merely skipped. */
export function isFailure(out: RunOutcome): boolean {
  return out.status !== 'ok' && out.status !== 'skipped';
}

/** Delay before retry number `attempt` (0-based): 1, 2, 4 minutes. */
export function retryDelayMs(attempt: number): number {
  return RETRY_BASE_MS * 2 ** Math.max(0, Math.min(attempt, 5));
}

/** Validate an IANA time zone name; absent means UTC. */
export function parseTimezone(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return 'UTC';
  const tz = typeof raw === 'string' ? raw.trim() : '';
  if (!tz || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) throw badRequest('INVALID_TIMEZONE', 'timezone must be an IANA time zone name such as "Europe/Istanbul" or "UTC".');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    parseExpression('0 0 * * *', { tz }).next();
  } catch {
    throw badRequest('INVALID_TIMEZONE', `"${tz}" is not a time zone this server knows.`);
  }
  return tz;
}

/** Validate the retry count: a whole number from 0 to MAX_SCHEDULE_RETRIES; absent means 0. */
export function parseRetries(raw: unknown): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_SCHEDULE_RETRIES) {
    throw badRequest('INVALID_RETRIES', `maxRetries must be a whole number from 0 to ${MAX_SCHEDULE_RETRIES}.`);
  }
  return raw;
}

const cronOptions = (tz: string | undefined, currentDate?: Date) =>
  !tz || tz === 'UTC' ? { utc: true, ...(currentDate ? { currentDate } : {}) } : { tz, ...(currentDate ? { currentDate } : {}) };

interface DueSchedule {
  id: string;
  projectId: string;
  functionId: string;
  cron: string;
  timezone: string;
  payload: unknown;
  nextRunAt: Date | null;
  retryAt: Date | null;
  attempt: number;
  maxRetries: number;
}

function badRequest(code: string, message: string): BadRequestException {
  return new BadRequestException({ statusCode: 400, code, message });
}

/** Normalise and validate a five-field cron expression. */
export function parseCron(raw: unknown): string {
  const cron = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!cron || cron.split(' ').length !== 5 || cron.length > 120) {
    throw badRequest('INVALID_CRON', 'cron must be a five-field expression such as "*/5 * * * *" (minute hour day month weekday).');
  }
  try {
    parseExpression(cron, { utc: true }).next();
  } catch {
    throw badRequest('INVALID_CRON', `"${cron}" is not a valid cron expression.`);
  }
  return cron;
}

/** The next run strictly after `after`, the expression read in `tz` (default UTC). */
export function nextRun(cron: string, after: Date, tz?: string): Date {
  return parseExpression(cron, cronOptions(tz, after)).next().toDate();
}

/** The shortest gap between consecutive runs over the next day's worth of occurrences (at most 1500 looked at). */
export function shortestIntervalMinutes(cron: string, from = new Date(), tz?: string): number {
  const it = parseExpression(cron, cronOptions(tz, from));
  let prev = it.next().toDate().getTime();
  let min = Infinity;
  const end = prev + 2 * 86_400_000;
  for (let i = 0; i < 1500; i++) {
    let t: number;
    try {
      t = it.next().toDate().getTime();
    } catch {
      break;
    }
    min = Math.min(min, t - prev);
    prev = t;
    if (t > end) break;
  }
  return min === Infinity ? Infinity : min / 60_000;
}

function parsePayload(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  const size = Buffer.byteLength(JSON.stringify(raw));
  if (size > MAX_SCHEDULE_PAYLOAD_BYTES) throw badRequest('PAYLOAD_TOO_LARGE', `payload is ${size} bytes of JSON; the limit is ${MAX_SCHEDULE_PAYLOAD_BYTES}.`);
  return raw;
}

function view(r: any): ScheduleView {
  return {
    id: r.id,
    cron: r.cron,
    timezone: r.timezone ?? 'UTC',
    payload: r.payload ?? null,
    enabled: r.enabled,
    maxRetries: r.maxRetries ?? 0,
    attempt: r.attempt ?? 0,
    retryAt: r.retryAt ? new Date(r.retryAt).toISOString() : null,
    nextRunAt: r.nextRunAt ? new Date(r.nextRunAt).toISOString() : null,
    lastRunAt: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
    lastStatus: r.lastStatus ?? null,
    lastError: r.lastError ?? null,
    ...codeBeside('lastErrorCode', functionErrorCode, r.lastError),
    createdAt: new Date(r.createdAt).toISOString(),
  };
}

/**
 * Cron triggers of Functions (plan 3.5, Stage 4). CRUD in the control plane's order (gates 1-2 as 404, the caller's
 * access, gates 3-4 as 403), and a minute tick on the scheduler leader (CronLeaderService governs every @Cron job).
 *
 * Exactly-once per slot: the tick claims a due row with a conditional update on its `nextRunAt`, so a second
 * replica or a late tick cannot fire the same slot again. Overlap: a run is skipped while the previous run of the
 * same schedule is still active (Redis key with the wall clock as TTL, plus an in-process set). No retry.
 */
@Injectable()
export class FunctionSchedulesService {
  private readonly logger = new Logger(FunctionSchedulesService.name);
  private readonly active = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly limits: FunctionLimitsService,
    private readonly gateway: FunctionsGatewayService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly alerts?: FunctionAlertsService,
  ) {}

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private async fn(projectId: string, rawSlug: string): Promise<{ id: string }> {
    const slug = validateSlug(rawSlug);
    const fn = await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true } });
    if (!fn) throw new NotFoundException(coded('FUNCTION_NOT_FOUND', 'Function not found'));
    return fn;
  }

  private async row(projectId: string, functionId: string, id: string) {
    const r = typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? await this.prisma.edgeFunctionSchedule.findFirst({ where: { id, projectId, functionId } }) : null;
    if (!r) throw new NotFoundException(coded('FUNCTION_SCHEDULE_NOT_FOUND', 'Schedule not found'));
    return r;
  }

  private async assertInterval(projectId: string, cron: string, tz?: string): Promise<void> {
    const min = (await this.limits.forProject(projectId)).scheduleMinMinutes;
    const gap = shortestIntervalMinutes(cron, new Date(), tz);
    if (gap < min) {
      throw badRequest('SCHEDULE_INTERVAL_TOO_SHORT', `This plan runs a schedule at most every ${min} minute${min === 1 ? '' : 's'}; "${cron}" runs every ${gap} minute${gap === 1 ? '' : 's'}.`);
    }
  }

  async list(projectId: string, slug: string, userId: string | undefined): Promise<ScheduleView[]> {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const rows = await this.prisma.edgeFunctionSchedule.findMany({ where: { projectId, functionId: fn.id }, orderBy: { createdAt: 'asc' } });
    return rows.map(view);
  }

  async create(projectId: string, slug: string, body: any, userId: string | undefined): Promise<ScheduleView> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const cron = parseCron(body?.cron);
    const timezone = parseTimezone(body?.timezone);
    const maxRetries = parseRetries(body?.maxRetries);
    const payload = parsePayload(body?.payload);
    const enabled = body?.enabled === undefined ? true : body.enabled === true;
    await this.assertInterval(projectId, cron, timezone);
    const count = await this.prisma.edgeFunctionSchedule.count({ where: { functionId: fn.id } });
    if (count >= MAX_SCHEDULES_PER_FUNCTION) throw badRequest('TOO_MANY_SCHEDULES', `A function can have at most ${MAX_SCHEDULES_PER_FUNCTION} schedules.`);
    const inProject = await this.prisma.edgeFunctionSchedule.count({ where: { projectId } });
    if (inProject >= MAX_SCHEDULES_PER_PROJECT) throw badRequest('TOO_MANY_SCHEDULES', `A project can have at most ${MAX_SCHEDULES_PER_PROJECT} schedules.`);
    const r = await this.prisma.edgeFunctionSchedule.create({
      data: { projectId, functionId: fn.id, cron, timezone, maxRetries, payload: payload as any, enabled, nextRunAt: enabled ? nextRun(cron, new Date(), timezone) : null, createdBy: userId ?? null },
    });
    void auditFunctions(this.prisma, this.logger, { userId, via: 'session', action: 'functions.schedule_create', projectId, metadata: { function: slug, scheduleId: r.id, cron, timezone, enabled } });
    return view(r);
  }

  async update(projectId: string, slug: string, id: string, body: any, userId: string | undefined): Promise<ScheduleView> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const existing = await this.row(projectId, fn.id, id);
    const cron = body?.cron === undefined ? existing.cron : parseCron(body.cron);
    const timezone = body?.timezone === undefined ? (existing.timezone ?? 'UTC') : parseTimezone(body.timezone);
    const maxRetries = body?.maxRetries === undefined ? (existing.maxRetries ?? 0) : parseRetries(body.maxRetries);
    if (cron !== existing.cron || timezone !== (existing.timezone ?? 'UTC')) await this.assertInterval(projectId, cron, timezone);
    const enabled = body?.enabled === undefined ? existing.enabled : body.enabled === true;
    // A change of timetable, retries or switch drops a pending retry: the new settings start clean.
    const data: Record<string, unknown> = { cron, timezone, maxRetries, enabled, nextRunAt: enabled ? nextRun(cron, new Date(), timezone) : null, retryAt: null, attempt: 0 };
    if (body && 'payload' in body) data.payload = parsePayload(body.payload) as any;
    const r = await this.prisma.edgeFunctionSchedule.update({ where: { id: existing.id }, data });
    void auditFunctions(this.prisma, this.logger, { userId, via: 'session', action: 'functions.schedule_update', projectId, metadata: { function: slug, scheduleId: r.id, cron, timezone, enabled } });
    return view(r);
  }

  async remove(projectId: string, slug: string, id: string, userId: string | undefined): Promise<{ deleted: true }> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const existing = await this.row(projectId, fn.id, id);
    await this.prisma.edgeFunctionSchedule.delete({ where: { id: existing.id } });
    void auditFunctions(this.prisma, this.logger, { userId, via: 'session', action: 'functions.schedule_delete', projectId, metadata: { function: slug, scheduleId: existing.id, cron: existing.cron } });
    return { deleted: true };
  }

  /**
   * Run a schedule now (Stage 16), with its payload, in the background: 202 for the caller, the outcome lands on the
   * row and in the call history (trigger cron). One attempt: no retry and no failed-schedule alert, the person who
   * pressed the button watches it. Refused with 409 while the previous run of the same schedule is still active.
   */
  async runNow(projectId: string, slug: string, id: string, userId: string | undefined): Promise<{ started: true; scheduleId: string }> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const s = await this.row(projectId, fn.id, id);
    const token = await this.acquire(s.id);
    if (!token) throw new ConflictException({ statusCode: 409, code: 'SCHEDULE_RUNNING', message: 'The previous run of this schedule is still going.' });
    void this.run({ id: s.id, projectId, functionId: fn.id, payload: s.payload, maxRetries: 0, attempt: 0 }, new Date(), token, { manual: true });
    return { started: true, scheduleId: s.id };
  }

  /**
   * Every minute on the leader. A no-op while the server switch is off. Returns how many runs it started.
   * Fair across projects (N5, M1): the tick reads at most SCHEDULES_PER_PROJECT_PER_TICK due rows per project (in
   * SQL), so one project's many schedules never hide another project's; its further due rows run next minute. A plan
   * whose minimum interval grew since a schedule was made (downgrade, N10) is honoured here: the next run is never
   * sooner than that minimum. A row is due for its regular slot (`nextRunAt`) or for a retry (`retryAt`); a regular
   * slot drops any pending retry.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async tick(now = new Date()): Promise<number> {
    if (!this.gates.serverEnabled()) return 0;
    let started = 0;
    const perProject = new Map<string, number>();
    const minMinutes = new Map<string, number>();
    const due = await this.dueRows(now);
    for (const s of due) {
      if (started >= SCHEDULES_PER_TICK) break;
      const used = perProject.get(s.projectId) ?? 0;
      const regular = s.nextRunAt !== null && new Date(s.nextRunAt).getTime() <= now.getTime();
      if (regular) {
        if (!minMinutes.has(s.projectId)) {
          const limits = await this.limits.forProject(s.projectId).catch(() => null);
          minMinutes.set(s.projectId, limits?.scheduleMinMinutes ?? 1);
        }
        // The next slot after now, at least the plan's minimum away.
        const floor = new Date(now.getTime() + (minMinutes.get(s.projectId)! - 1) * 60_000);
        let next: Date;
        try {
          next = nextRun(s.cron, floor, s.timezone);
        } catch (err) {
          // Its timetable cannot be read any more: this one schedule stops with a reason. Thrown on, it would end the
          // tick for every project after it, again every minute.
          this.logger.warn(`Schedule ${s.id} has no next run ("${s.cron}", ${s.timezone}): ${(err as Error)?.message ?? err}`);
          await this.prisma.edgeFunctionSchedule
            .updateMany({
              where: { id: s.id, nextRunAt: s.nextRunAt },
              data: { nextRunAt: null, retryAt: null, attempt: 0, lastStatus: 'error', lastError: 'The next run could not be worked out from this timetable. Save the schedule again to restart it.' },
            })
            .catch(() => undefined);
          continue;
        }
        if (used >= SCHEDULES_PER_PROJECT_PER_TICK) {
          await this.prisma.edgeFunctionSchedule
            .updateMany({ where: { id: s.id, nextRunAt: s.nextRunAt }, data: { nextRunAt: next, lastStatus: 'deferred' } })
            .catch(() => undefined);
          continue;
        }
        // Claim the slot: only the update that still sees the old nextRunAt wins. A late tick fires once, for the
        // latest missed slot. The regular run replaces a pending retry.
        const claimed = await this.prisma.edgeFunctionSchedule.updateMany({
          where: { id: s.id, nextRunAt: s.nextRunAt },
          data: { nextRunAt: next, retryAt: null, attempt: 0 },
        });
        if (claimed.count !== 1) continue;
        s.attempt = 0;
      } else {
        if (used >= SCHEDULES_PER_PROJECT_PER_TICK) {
          await this.prisma.edgeFunctionSchedule
            .updateMany({ where: { id: s.id, retryAt: s.retryAt }, data: { retryAt: new Date(now.getTime() + 60_000) } })
            .catch(() => undefined);
          continue;
        }
        const claimed = await this.prisma.edgeFunctionSchedule.updateMany({ where: { id: s.id, retryAt: s.retryAt }, data: { retryAt: null } });
        if (claimed.count !== 1) continue;
      }
      perProject.set(s.projectId, used + 1);
      const token = await this.acquire(s.id);
      if (!token) {
        await this.prisma.edgeFunctionSchedule.update({ where: { id: s.id }, data: { lastRunAt: now, lastStatus: 'skipped' } }).catch(() => undefined);
        continue;
      }
      started++;
      void this.run(s, now, token);
    }
    return started;
  }

  /**
   * The due rows of one tick, fairly: at most SCHEDULES_PER_PROJECT_PER_TICK per project (the oldest of each), then
   * oldest first across projects (M1). A project's further due rows wait for the next tick without hiding anyone
   * else's. A row is due when its regular slot or its retry has come.
   */
  async dueRows(now: Date): Promise<DueSchedule[]> {
    return (await this.prisma.$queryRawUnsafe(
      `SELECT "id", "projectId", "functionId", "cron", "timezone", "payload", "nextRunAt", "retryAt", "attempt", "maxRetries" FROM (
         SELECT "id", "project_id" AS "projectId", "function_id" AS "functionId", "cron", "timezone", "payload",
                "next_run_at" AS "nextRunAt", "retry_at" AS "retryAt", "attempt", "max_retries" AS "maxRetries",
                LEAST("next_run_at", "retry_at") AS "dueAt",
                row_number() OVER (PARTITION BY "project_id" ORDER BY LEAST("next_run_at", "retry_at"), "id") AS "rn"
           FROM "edge_function_schedules"
          WHERE "enabled" = true AND ("next_run_at" <= $1 OR "retry_at" <= $1)
       ) AS "due"
       WHERE "rn" <= $2
       ORDER BY "dueAt", "id"
       LIMIT $3`,
      now,
      SCHEDULES_PER_PROJECT_PER_TICK,
      TICK_READ,
    )) as DueSchedule[];
  }

  /**
   * Runs one schedule; the outcome lands on the row and in the call history. A failed run with retries left is
   * planned again (1, 2, 4 minutes later); a run that failed for good raises the failed-schedule alert.
   */
  async run(
    s: { id: string; projectId: string; functionId: string; payload: unknown; maxRetries?: number; attempt?: number },
    at: Date,
    token = '',
    opts: { manual?: boolean } = {},
  ): Promise<void> {
    let out: RunOutcome;
    try {
      out = await this.gateway.invokeScheduled(s.projectId, s.functionId, s.payload ?? null);
    } catch (err) {
      this.logger.warn(`Scheduled run of ${s.id} failed: ${(err as Error)?.message ?? err}`);
      out = { status: 'error', httpStatus: null, error: 'The run could not be started.' };
    }
    try {
      const attempt = s.attempt ?? 0;
      const failed = isFailure(out);
      const retry = !opts.manual && failed && isRetryable(out) && attempt < (s.maxRetries ?? 0);
      const lastError = failed ? (out.error || (out.httpStatus ? `HTTP ${out.httpStatus}` : out.status)).slice(0, 300) : null;
      const data: Record<string, unknown> = { lastRunAt: at, lastStatus: out.status, lastError };
      if (!opts.manual) {
        data.attempt = retry ? attempt + 1 : 0;
        data.retryAt = retry ? new Date(Date.now() + retryDelayMs(attempt)) : null;
      }
      await this.prisma.edgeFunctionSchedule.update({ where: { id: s.id }, data }).catch(() => undefined);
      if (failed && !retry && !opts.manual) {
        await this.alerts?.scheduleFailed({ projectId: s.projectId, functionId: s.functionId, scheduleId: s.id, status: out.status, httpStatus: out.httpStatus, error: lastError, attempts: attempt + 1 }).catch(() => undefined);
      }
    } finally {
      await this.release(s.id, token);
    }
  }

  private key(id: string): string {
    return `fn:sched-run:${id}`;
  }

  /** Overlap guard: null while the previous run of this schedule is active (on any replica); else this run's token. */
  private async acquire(id: string): Promise<string | null> {
    if (this.active.has(id)) return null;
    const token = randomUUID();
    const client = this.redis?.getDurableClient?.();
    if (client) {
      try {
        // Longest wall clock plus slack; a crashed replica's key expires by itself.
        const ok = await client.set(this.key(id), token, 'PX', 160_000, 'NX');
        if (ok !== 'OK') return null;
      } catch {
        /* Redis down: in-process guard only */
      }
    }
    this.active.add(id);
    return token;
  }

  /** Releases only this run's key (N10): a key that expired and was taken by a later run stays. */
  private async release(id: string, token: string): Promise<void> {
    this.active.delete(id);
    try {
      await this.redis?.getDurableClient?.().eval(RELEASE_IF_OWNER, 1, this.key(id), token);
    } catch {
      /* expires by itself */
    }
  }
}
