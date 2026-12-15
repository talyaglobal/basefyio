import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { EdgeFunctionsGatesService, functionsSwitchOn, suspensionOf } from './edge-functions-gates.service';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';

/** At most this many projects are cleaned per run, so one run never turns into a long batch. */
export const ORPHAN_SWEEP_BATCH = 50;

export interface OrphanSweepResult {
  /** Projects whose Functions rows outlived the project row (team delete, a failed teardown). */
  rows: string[];
  /** Projects whose sandbox or build pods were unloaded at the router. */
  pods: string[];
}

/**
 * The orphan sweep of Functions (R4b, Stage 10). Leader-only like every `@Cron` (CronLeaderService), hourly:
 *
 * 1. Functions rows (functions, versions, secrets, schedules) whose project row no longer exists: a team delete
 *    that purged soft-deleted projects, or a teardown whose cleanup failed. They go through the same cleanup as a
 *    project delete (artefacts, then rows, then the sandbox).
 * 2. Pods the router holds for a project that no longer exists, is deleted, or has its Functions switch off:
 *    unloaded at the router. The router reaps idle sandboxes by itself; this catches the rest.
 *
 * Dark by default: nothing runs while the server gate (EDGE_FUNCTIONS_ENABLED) is off.
 */
@Injectable()
export class FunctionsOrphanSweepService {
  private readonly logger = new Logger(FunctionsOrphanSweepService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly cleanup: EdgeFunctionsCleanupService,
    @Inject(FUNCTION_RUNTIME) private readonly runtime: FunctionRuntime,
  ) {}

  @Cron('23 * * * *')
  async run(): Promise<OrphanSweepResult> {
    const out: OrphanSweepResult = { rows: [], pods: [] };
    if (!this.gates.serverEnabled() || this.running) return out;
    this.running = true;
    try {
      out.rows = await this.sweepRows().catch((err) => {
        this.logger.warn(`Functions orphan sweep (rows) failed: ${err?.message ?? err}`);
        return [];
      });
      out.pods = await this.sweepPods().catch((err) => {
        this.logger.warn(`Functions orphan sweep (pods) failed: ${err?.message ?? err}`);
        return [];
      });
      if (out.rows.length || out.pods.length) {
        this.logger.log(`Functions orphan sweep: data of ${out.rows.length} project(s) removed, pods of ${out.pods.length} project(s) unloaded`);
      }
      return out;
    } finally {
      this.running = false;
    }
  }

  private async sweepRows(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ project_id: string }>>`
      SELECT t.project_id FROM (
        SELECT project_id FROM edge_functions
        UNION SELECT project_id FROM edge_function_versions
        UNION SELECT project_id FROM project_function_secrets
        UNION SELECT project_id FROM edge_function_schedules
      ) t
      WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id)
      ORDER BY t.project_id
      LIMIT ${ORPHAN_SWEEP_BATCH}`;
    const done: string[] = [];
    for (const { project_id: projectId } of rows) {
      if (!projectId) continue;
      try {
        await this.cleanup.removeProjectData(projectId);
        done.push(projectId);
      } catch (err: any) {
        this.logger.warn(`Functions data of the deleted project ${projectId} not removed yet: ${err?.message ?? err}`);
      }
    }
    return done;
  }

  private async sweepPods(): Promise<string[]> {
    if (!this.runtime.listProjects || !this.runtime.unload) return [];
    const held = (await this.runtime.listProjects()).slice(0, 1000);
    if (!held.length) return [];
    const live = (await this.prisma.project.findMany({
      where: { id: { in: held } },
      select: { id: true, status: true, modules: true },
    })) as Array<{ id: string; status: string; modules: unknown }>;
    const byId = new Map(live.map((p) => [p.id, p]));
    const orphans = held.filter((id) => {
      const p = byId.get(id);
      if (!p || p.status === 'DELETED') return true;
      // Switched off or suspended by ROOT (Stage 19): the sandbox goes; a suspension whose stop failed is retried here.
      return !functionsSwitchOn(p.modules) || !!suspensionOf(p.modules);
    });
    const done: string[] = [];
    for (const projectId of orphans.slice(0, ORPHAN_SWEEP_BATCH)) {
      try {
        await this.runtime.unload(projectId);
        done.push(projectId);
      } catch (err: any) {
        this.logger.warn(`Function pods of project ${projectId} not unloaded: ${err?.message ?? err}`);
      }
    }
    return done;
  }
}
