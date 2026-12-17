import { BadRequestException, Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FunctionUsageService } from './function-usage.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';

export type InvocationStatus = 'ok' | 'error' | 'timeout' | 'crashed' | 'rejected';

export interface InvocationRecord {
  id: string;
  projectId: string;
  functionId: string;
  slug: string;
  versionId: string | null;
  status: InvocationStatus;
  httpStatus: number;
  durationMs: number;
  trigger: 'http' | 'cron' | 'event' | 'async';
  startedAt: Date;
  error: string | null;
}

export interface InvocationView {
  id: string;
  status: InvocationStatus;
  httpStatus: number | null;
  durationMs: number;
  cpuMs: number | null;
  trigger: string;
  startedAt: string;
  error: string | null;
}

export interface LogView {
  id: string;
  ts: string;
  level: string;
  invocationId: string | null;
  message: string;
}

/** Retention, in days, of the two tables (whole partitions are dropped). */
export const INVOCATION_RETENTION_DAYS = 14;
export const LOG_RETENTION_DAYS = 7;
/** Log lines one project may store per day; past it lines are counted as dropped. */
export const LOG_LINES_PER_PROJECT_PER_DAY = 100_000;
const MAX_MESSAGE = 10_000;
const LEVELS = new Set(['debug', 'info', 'log', 'warn', 'error']);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Invocations and logs of Functions (plan 3.5, Stage 3). Rows live in two raw-SQL tables partitioned by day,
 * whose partitions are UNLOGGED (see the migration). The gateway writes one invocation row per call; the
 * runtimes' log lines and per-call CPU time arrive through the signed ingest route.
 */
@Injectable()
export class FunctionInvocationsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(FunctionInvocationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly usage?: FunctionUsageService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.gates.serverEnabled()) return;
    await this.maintainPartitions().catch((err) => this.logger.warn(`Function log partitions not prepared: ${err?.message ?? err}`));
  }

  async record(r: InvocationRecord): Promise<void> {
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO function_invocations (id, project_id, function_id, slug, version_id, status, http_status, duration_ms, trigger, error, started_at)
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      r.id,
      r.projectId,
      r.functionId,
      r.slug,
      r.versionId,
      r.status,
      r.httpStatus,
      Math.max(0, Math.round(r.durationMs)),
      r.trigger,
      r.error ? r.error.slice(0, 1000) : null,
      r.startedAt,
    );
  }

  /**
   * A batch from the router: log lines and per-call CPU time. The router has already proved the batch is
   * signed; events are still validated one by one, and a project's daily line cap applies.
   */
  async ingest(body: unknown): Promise<{ logs: number; ends: number; dropped: number }> {
    const events = (body as { events?: unknown })?.events;
    if (!Array.isArray(events) || events.length > 5000) throw new BadRequestException('events must be an array of at most 5000 items');
    const rows: Array<[string, string, string | null, Date, string, string]> = [];
    let ends = 0;
    let dropped = 0;
    const perProject = new Map<string, number>();
    for (const e of events as any[]) {
      if (!e || typeof e !== 'object' || !ID.test(String(e.project)) || !ID.test(String(e.slug))) continue;
      const ts = new Date(String(e.ts));
      if (Number.isNaN(ts.getTime())) continue;
      const inv = typeof e.invocationId === 'string' && /^[0-9a-f-]{36}$/i.test(e.invocationId) ? e.invocationId : null;
      if (e.type === 'end') {
        if (!inv) continue;
        const cpu = Math.max(0, Math.min(2_147_483_647, Math.round(Number(e.cpuMs) || 0)));
        await this.prisma.$executeRawUnsafe(
          `UPDATE function_invocations SET cpu_ms = $1 WHERE id = $2::uuid AND project_id = $3 AND started_at > now() - interval '1 day'`,
          cpu,
          inv,
          e.project,
        );
        ends++;
        continue;
      }
      if (e.type === 'idle') {
        // CPU a function used between calls (L3): metered as compute, at most a minute per event.
        const ms = Math.max(0, Math.min(60_000, Math.round(Number(e.cpuMs) || 0)));
        if (ms > 0) await this.usage?.recordCompute(e.project, ms).catch(() => undefined);
        continue;
      }
      if (e.type !== 'log') continue;
      perProject.set(e.project, (perProject.get(e.project) ?? 0) + 1);
      const level = LEVELS.has(String(e.level)) ? String(e.level) : 'log';
      rows.push([e.project, e.slug, inv, ts, level, String(e.message ?? '').slice(0, MAX_MESSAGE)]);
    }
    // Daily cap per project: lines past it are counted, not stored.
    const allowed = new Map<string, number>();
    for (const [project, n] of perProject) allowed.set(project, await this.reserveLines(project, n));
    const droppedPer = new Map<string, number>();
    const kept = rows.filter((r) => {
      const left = allowed.get(r[0]) ?? 0;
      if (left <= 0) {
        dropped++;
        droppedPer.set(r[0], (droppedPer.get(r[0]) ?? 0) + 1);
        return false;
      }
      allowed.set(r[0], left - 1);
      return true;
    });
    if (dropped) await this.noteDropped(droppedPer).catch(() => undefined);
    for (let i = 0; i < kept.length; i += 500) {
      const chunk = kept.slice(i, i + 500);
      const values: unknown[] = [];
      const tuples = chunk.map((r, j) => {
        values.push(...r);
        const b = j * 6;
        return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`;
      });
      await this.prisma.$executeRawUnsafe(`INSERT INTO function_logs (project_id, slug, invocation_id, ts, level, message) VALUES ${tuples.join(', ')}`, ...values);
    }
    return { logs: kept.length, ends, dropped };
  }

  /** How many of `n` lines the project may still store today. Without Redis, all. */
  private async reserveLines(projectId: string, n: number): Promise<number> {
    if (!this.redis) return n;
    try {
      const d = this.redis.durable();
      const key = `fn:loglines:${projectId}:${dayKey(new Date())}`;
      const after = await d.incrby(key, n);
      if (after === n) await d.expire(key, 2 * 86_400);
      const before = after - n;
      return Math.max(0, Math.min(n, LOG_LINES_PER_PROJECT_PER_DAY - before));
    } catch {
      return n;
    }
  }

  private async noteDropped(perProject: Map<string, number>): Promise<void> {
    if (!this.redis) return;
    const d = this.redis.durable();
    const day = dayKey(new Date());
    for (const [project, n] of perProject) {
      if (n <= 0) continue;
      const key = `fn:logdropped:${project}:${day}`;
      const after = await d.incrby(key, n);
      if (after === n) await d.expire(key, 2 * 86_400);
    }
  }

  async dropped(projectId: string): Promise<number> {
    if (!this.redis) return 0;
    try {
      return Number((await this.redis.durable().get(`fn:logdropped:${projectId}:${dayKey(new Date())}`)) ?? 0);
    } catch {
      return 0;
    }
  }

  async list(projectId: string, slug: string, q: { limit?: unknown; before?: unknown; status?: unknown }): Promise<{ items: InvocationView[]; nextBefore: string | null }> {
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const before = q.before ? new Date(String(q.before)) : null;
    if (before && Number.isNaN(before.getTime())) throw new BadRequestException('before must be an ISO date');
    const status = q.status === 'ok' ? 'ok' : q.status === 'error' ? 'error' : null;
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT id, status, http_status, duration_ms, cpu_ms, trigger, started_at, error FROM function_invocations
       WHERE project_id = $1 AND slug = $2 AND ($3::timestamptz IS NULL OR started_at < $3::timestamptz)
         AND ($4::text IS NULL OR ($4 = 'ok' AND status = 'ok') OR ($4 = 'error' AND status <> 'ok'))
       ORDER BY started_at DESC LIMIT $5`,
      projectId,
      slug,
      before,
      status,
      limit + 1,
    )) as any[];
    const items = rows.slice(0, limit).map(toInvocation);
    return { items, nextBefore: rows.length > limit ? items[items.length - 1].startedAt : null };
  }

  async get(projectId: string, slug: string, id: string): Promise<(InvocationView & { logs: Array<{ ts: string; level: string; message: string }> }) | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT id, status, http_status, duration_ms, cpu_ms, trigger, started_at, error FROM function_invocations WHERE id = $1::uuid AND project_id = $2 AND slug = $3 LIMIT 1`,
      id,
      projectId,
      slug,
    )) as any[];
    if (!rows.length) return null;
    const logs = (await this.prisma.$queryRawUnsafe(
      `SELECT ts, level, message FROM function_logs WHERE project_id = $1 AND slug = $2 AND invocation_id = $3 ORDER BY ts, id LIMIT 2000`,
      projectId,
      slug,
      id,
    )) as any[];
    return { ...toInvocation(rows[0]), logs: logs.map((l) => ({ ts: new Date(l.ts).toISOString(), level: l.level, message: l.message })) };
  }

  async logs(projectId: string, slug: string, q: { limit?: unknown; since?: unknown; invocationId?: unknown }): Promise<{ items: LogView[]; dropped: number }> {
    const limit = Math.min(1000, Math.max(1, Number(q.limit) || 200));
    const since = q.since ? new Date(String(q.since)) : new Date(Date.now() - 3_600_000);
    if (Number.isNaN(since.getTime())) throw new BadRequestException('since must be an ISO date');
    const inv = typeof q.invocationId === 'string' && q.invocationId ? q.invocationId : null;
    if (inv && !/^[0-9a-f-]{36}$/i.test(inv)) throw new BadRequestException('invocationId is not an invocation id');
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT id, ts, level, invocation_id, message FROM function_logs
       WHERE project_id = $1 AND slug = $2 AND ts > $3::timestamptz AND ($4::text IS NULL OR invocation_id = $4)
       ORDER BY ts, id LIMIT $5`,
      projectId,
      slug,
      since,
      inv,
      limit,
    )) as any[];
    return {
      items: rows.map((r) => ({ id: String(r.id), ts: new Date(r.ts).toISOString(), level: r.level, invocationId: r.invocation_id ?? null, message: r.message })),
      dropped: await this.dropped(projectId),
    };
  }

  /** Remove a project's rows (project teardown). */
  async removeProject(projectId: string): Promise<void> {
    await this.prisma.$executeRawUnsafe(`DELETE FROM function_logs WHERE project_id = $1`, projectId);
    await this.prisma.$executeRawUnsafe(`DELETE FROM function_invocations WHERE project_id = $1`, projectId);
  }

  /** Daily on the leader, and at start: partitions for today and the next three days; old ones dropped. */
  @Cron('7 * * * *')
  async maintainPartitions(now = new Date()): Promise<{ created: string[]; dropped: string[] }> {
    if (!this.gates.serverEnabled()) return { created: [], dropped: [] };
    const created: string[] = [];
    const dropped: string[] = [];
    for (const [table, column, keep] of [
      ['function_invocations', 'started_at', INVOCATION_RETENTION_DAYS],
      ['function_logs', 'ts', LOG_RETENTION_DAYS],
    ] as const) {
      for (let i = 0; i < 4; i++) {
        const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
        const to = new Date(from.getTime() + 86_400_000);
        const name = `${table}_p${dayKey(from)}`;
        if (await this.createPartition(table, column, name, from, to)) created.push(name);
      }
      const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - keep));
      const parts = (await this.prisma.$queryRawUnsafe(
        `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = $1`,
        table,
      )) as Array<{ name: string }>;
      for (const { name } of parts) {
        const m = new RegExp(`^${table}_p(\\d{8})$`).exec(name);
        if (!m) continue;
        if (m[1] < dayKey(cutoff)) {
          await this.prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${name}"`);
          dropped.push(name);
        }
      }
      await this.prisma.$executeRawUnsafe(`DELETE FROM "${table}_default" WHERE "${column}" < $1::timestamptz`, cutoff);
    }
    return { created, dropped };
  }

  /** Create one day's partition, moving rows the DEFAULT partition already holds for that day. */
  private async createPartition(table: string, column: string, name: string, from: Date, to: Date): Promise<boolean> {
    const exists = (await this.prisma.$queryRawUnsafe(`SELECT to_regclass($1) IS NOT NULL AS e`, name)) as Array<{ e: boolean }>;
    if (exists[0]?.e) return false;
    const f = from.toISOString();
    const t = to.toISOString();
    await this.prisma.$transaction([
      this.prisma.$executeRawUnsafe(`CREATE TEMP TABLE IF NOT EXISTS bf_fn_move (LIKE "${table}") ON COMMIT DROP`),
      this.prisma.$executeRawUnsafe(`INSERT INTO bf_fn_move SELECT * FROM "${table}_default" WHERE "${column}" >= '${f}' AND "${column}" < '${t}'`),
      this.prisma.$executeRawUnsafe(`DELETE FROM "${table}_default" WHERE "${column}" >= '${f}' AND "${column}" < '${t}'`),
      this.prisma.$executeRawUnsafe(`CREATE UNLOGGED TABLE "${name}" PARTITION OF "${table}" FOR VALUES FROM ('${f}') TO ('${t}')`),
      this.prisma.$executeRawUnsafe(`INSERT INTO "${table}" SELECT * FROM bf_fn_move`),
    ]);
    return true;
  }
}

function toInvocation(r: any): InvocationView {
  return {
    id: String(r.id),
    status: r.status,
    httpStatus: r.http_status ?? null,
    durationMs: Number(r.duration_ms),
    cpuMs: r.cpu_ms === null || r.cpu_ms === undefined ? null : Number(r.cpu_ms),
    trigger: r.trigger,
    startedAt: new Date(r.started_at).toISOString(),
    error: r.error ?? null,
  };
}
