import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { validateSlug } from './edge-functions.service';
import { FUNCTIONS_BUCKET } from './edge-functions.constants';
import { FunctionInvocationsService, FunctionMetrics, parseMetricsRange } from './function-invocations.service';
import { FunctionUsageService } from './function-usage.service';
import { FunctionLimitsService } from './function-limits';
import { EGRESS_MODULE_KEY, egressAllowList, parseEgressAllowList } from './function-egress';
import { FunctionEnvStampService } from './function-env-stamp.service';

/**
 * Read side of Functions (Stage 3) and the project's egress allow-list. Same order as the control plane:
 * gates 1-2 (404), the caller's access, gates 3-4 (403). Every query is bound to the project of the path
 * and to a live function of that project.
 */
const METRICS_CACHE_SECONDS = 30;

@Injectable()
export class FunctionsInsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly storage: StorageService,
    private readonly invocations: FunctionInvocationsService,
    private readonly usageSvc: FunctionUsageService,
    private readonly limits: FunctionLimitsService,
    @Optional() private readonly envStamp?: FunctionEnvStampService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private async fn(projectId: string, rawSlug: string): Promise<{ id: string; slug: string }> {
    const slug = validateSlug(rawSlug);
    const fn = await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true, slug: true } });
    if (!fn) throw new NotFoundException('Function not found');
    return fn;
  }

  async usage(projectId: string, userId: string | undefined) {
    await this.open(projectId, userId, false);
    const [u, l] = await Promise.all([this.usageSvc.current(projectId), this.limits.forProject(projectId)]);
    return {
      ...u,
      limits: { invocationsMonth: l.invocationsMonth, wallClockMs: l.wallClockMs, cpuMs: l.cpuMs, memoryMb: l.memoryMb, concurrency: l.concurrency, functions: l.functions, maxBodyBytes: l.maxBodyBytes },
    };
  }

  async egress(projectId: string, userId: string | undefined): Promise<{ hosts: string[] }> {
    await this.open(projectId, userId, false);
    const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { modules: true } });
    return { hosts: egressAllowList(p?.modules) };
  }

  async setEgress(projectId: string, body: unknown, userId: string | undefined): Promise<{ hosts: string[] }> {
    await this.open(projectId, userId, true);
    const hosts = parseEgressAllowList(body);
    // One statement on the JSON column, so a concurrent change of another module key is not lost (F12).
    await this.prisma.$executeRawUnsafe(
      `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], $2::jsonb, true) WHERE "id" = $3`,
      EGRESS_MODULE_KEY,
      JSON.stringify(hosts),
      projectId,
    );
    // The egress list is part of every function's environment: the next call on any replica reloads it.
    await this.envStamp?.bump(projectId);
    return { hosts };
  }

  async source(projectId: string, rawSlug: string, rawNumber: string, userId: string | undefined): Promise<{ stream: NodeJS.ReadableStream; size: number }> {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, rawSlug);
    const number = Number(rawNumber);
    const v = Number.isInteger(number) && number > 0
      ? await this.prisma.edgeFunctionVersion.findFirst({ where: { functionId: fn.id, projectId, number }, select: { sourceKey: true, sourceSize: true } })
      : null;
    if (!v) throw new NotFoundException('Version not found');
    const { stream } = await this.storage.getPlatformObject(FUNCTIONS_BUCKET, v.sourceKey);
    return { stream, size: v.sourceSize };
  }

  async list(projectId: string, slug: string, q: Record<string, unknown>, userId: string | undefined) {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    return this.invocations.list(projectId, fn.slug, q);
  }

  async get(projectId: string, slug: string, id: string, userId: string | undefined) {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const inv = await this.invocations.get(projectId, fn.slug, id);
    if (!inv) throw new NotFoundException('Invocation not found');
    return inv;
  }

  /**
   * Per-function series (Stage 18), read from the call history. Cached for METRICS_CACHE_SECONDS per function and
   * range, so a dashboard left open (or a script) costs the platform database at most one pair of queries per window.
   */
  async metrics(projectId: string, slug: string, rawRange: unknown, userId: string | undefined): Promise<FunctionMetrics> {
    const range = parseMetricsRange(rawRange);
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const key = `fn:metrics:${projectId}:${fn.slug}:${range}`;
    const hit = await this.redis?.get(key).catch(() => null);
    if (hit) {
      try {
        return JSON.parse(hit) as FunctionMetrics;
      } catch {
        /* recompute */
      }
    }
    const out = await this.invocations.metrics(projectId, fn.slug, range);
    await this.redis?.set(key, JSON.stringify(out), METRICS_CACHE_SECONDS).catch(() => undefined);
    return out;
  }

  async logs(projectId: string, slug: string, q: Record<string, unknown>, userId: string | undefined) {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    return this.invocations.logs(projectId, fn.slug, q);
  }
}
