import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { validateSlug } from './edge-functions.service';
import { FunctionLimitsService } from './function-limits';
import { FunctionsGatewayService } from './functions-gateway.service';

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

export interface ScheduleView {
  id: string;
  cron: string;
  payload: unknown | null;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
}

function badRequest(code: string, message: string): BadRequestException {
  return new BadRequestException({ statusCode: 400, code, message });
}

/** Normalise and validate a five-field cron expression (UTC). */
export function parseCron(raw: unknown): string {
  const cron = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!cron || cron.split(' ').length !== 5 || cron.length > 120) {
    throw badRequest('INVALID_CRON', 'cron must be a five-field expression such as "*/5 * * * *" (minute hour day month weekday, UTC).');
  }
  try {
    parseExpression(cron, { utc: true }).next();
  } catch {
    throw badRequest('INVALID_CRON', `"${cron}" is not a valid cron expression.`);
  }
  return cron;
}

/** The next run strictly after `after`. */
export function nextRun(cron: string, after: Date): Date {
  return parseExpression(cron, { utc: true, currentDate: after }).next().toDate();
}

/** The shortest gap between consecutive runs over the next day's worth of occurrences (at most 1500 looked at). */
export function shortestIntervalMinutes(cron: string, from = new Date()): number {
  const it = parseExpression(cron, { utc: true, currentDate: from });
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
    payload: r.payload ?? null,
    enabled: r.enabled,
    nextRunAt: r.nextRunAt ? new Date(r.nextRunAt).toISOString() : null,
    lastRunAt: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
    lastStatus: r.lastStatus ?? null,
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
  ) {}

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private async fn(projectId: string, rawSlug: string): Promise<{ id: string }> {
    const slug = validateSlug(rawSlug);
    const fn = await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true } });
    if (!fn) throw new NotFoundException('Function not found');
    return fn;
  }

  private async row(projectId: string, functionId: string, id: string) {
    const r = typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? await this.prisma.edgeFunctionSchedule.findFirst({ where: { id, projectId, functionId } }) : null;
    if (!r) throw new NotFoundException('Schedule not found');
    return r;
  }

  private async assertInterval(projectId: string, cron: string): Promise<void> {
    const min = (await this.limits.forProject(projectId)).scheduleMinMinutes;
    const gap = shortestIntervalMinutes(cron);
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
    const payload = parsePayload(body?.payload);
    const enabled = body?.enabled === undefined ? true : body.enabled === true;
    await this.assertInterval(projectId, cron);
    const count = await this.prisma.edgeFunctionSchedule.count({ where: { functionId: fn.id } });
    if (count >= MAX_SCHEDULES_PER_FUNCTION) throw badRequest('TOO_MANY_SCHEDULES', `A function can have at most ${MAX_SCHEDULES_PER_FUNCTION} schedules.`);
    const inProject = await this.prisma.edgeFunctionSchedule.count({ where: { projectId } });
    if (inProject >= MAX_SCHEDULES_PER_PROJECT) throw badRequest('TOO_MANY_SCHEDULES', `A project can have at most ${MAX_SCHEDULES_PER_PROJECT} schedules.`);
    const r = await this.prisma.edgeFunctionSchedule.create({
      data: { projectId, functionId: fn.id, cron, payload: payload as any, enabled, nextRunAt: enabled ? nextRun(cron, new Date()) : null, createdBy: userId ?? null },
    });
    return view(r);
  }

  async update(projectId: string, slug: string, id: string, body: any, userId: string | undefined): Promise<ScheduleView> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const existing = await this.row(projectId, fn.id, id);
    const cron = body?.cron === undefined ? existing.cron : parseCron(body.cron);
    if (cron !== existing.cron) await this.assertInterval(projectId, cron);
    const enabled = body?.enabled === undefined ? existing.enabled : body.enabled === true;
    const data: Record<string, unknown> = { cron, enabled, nextRunAt: enabled ? nextRun(cron, new Date()) : null };
    if (body && 'payload' in body) data.payload = parsePayload(body.payload) as any;
    const r = await this.prisma.edgeFunctionSchedule.update({ where: { id: existing.id }, data });
    return view(r);
  }

  async remove(projectId: string, slug: string, id: string, userId: string | undefined): Promise<{ deleted: true }> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const existing = await this.row(projectId, fn.id, id);
    await this.prisma.edgeFunctionSchedule.delete({ where: { id: existing.id } });
    return { deleted: true };
  }

  /**
   * Every minute on the leader. A no-op while the server switch is off. Returns how many runs it started.
   * Fair across projects (N5, M1): the tick reads at most SCHEDULES_PER_PROJECT_PER_TICK due rows per project (in
   * SQL), so one project's many schedules never hide another project's; its further due rows run next minute. A plan whose minimum interval grew since a schedule was made
   * (downgrade, N10) is honoured here: the next run is never sooner than that minimum.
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
      if (!minMinutes.has(s.projectId)) {
        const limits = await this.limits.forProject(s.projectId).catch(() => null);
        minMinutes.set(s.projectId, limits?.scheduleMinMinutes ?? 1);
      }
      // The next slot after now, at least the plan's minimum away.
      const floor = new Date(now.getTime() + (minMinutes.get(s.projectId)! - 1) * 60_000);
      const next = nextRun(s.cron, floor);
      if (used >= SCHEDULES_PER_PROJECT_PER_TICK) {
        await this.prisma.edgeFunctionSchedule
          .updateMany({ where: { id: s.id, nextRunAt: s.nextRunAt }, data: { nextRunAt: next, lastStatus: 'deferred' } })
          .catch(() => undefined);
        continue;
      }
      // Claim the slot: only the update that still sees the old nextRunAt wins. A late tick fires once, for the
      // latest missed slot.
      const claimed = await this.prisma.edgeFunctionSchedule.updateMany({ where: { id: s.id, nextRunAt: s.nextRunAt }, data: { nextRunAt: next } });
      if (claimed.count !== 1) continue;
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
   * else's.
   */
  async dueRows(now: Date): Promise<Array<{ id: string; projectId: string; functionId: string; cron: string; payload: unknown; nextRunAt: Date }>> {
    return (await this.prisma.$queryRawUnsafe(
      `SELECT "id", "projectId", "functionId", "cron", "payload", "nextRunAt" FROM (
         SELECT "id", "project_id" AS "projectId", "function_id" AS "functionId", "cron", "payload", "next_run_at" AS "nextRunAt",
                row_number() OVER (PARTITION BY "project_id" ORDER BY "next_run_at", "id") AS "rn"
           FROM "edge_function_schedules"
          WHERE "enabled" = true AND "next_run_at" <= $1
       ) AS "due"
       WHERE "rn" <= $2
       ORDER BY "nextRunAt", "id"
       LIMIT $3`,
      now,
      SCHEDULES_PER_PROJECT_PER_TICK,
      TICK_READ,
    )) as Array<{ id: string; projectId: string; functionId: string; cron: string; payload: unknown; nextRunAt: Date }>;
  }

  /** Runs one schedule; the outcome lands on the row and in the call history. */
  async run(s: { id: string; projectId: string; functionId: string; payload: unknown }, at: Date, token = ''): Promise<void> {
    try {
      const out = await this.gateway.invokeScheduled(s.projectId, s.functionId, s.payload ?? null);
      await this.prisma.edgeFunctionSchedule.update({ where: { id: s.id }, data: { lastRunAt: at, lastStatus: out.status } }).catch(() => undefined);
    } catch (err) {
      this.logger.warn(`Scheduled run of ${s.id} failed: ${(err as Error)?.message ?? err}`);
      await this.prisma.edgeFunctionSchedule.update({ where: { id: s.id }, data: { lastRunAt: at, lastStatus: 'error' } }).catch(() => undefined);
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
