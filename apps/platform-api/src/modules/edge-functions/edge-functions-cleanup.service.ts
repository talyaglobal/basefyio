import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { FUNCTIONS_BUCKET } from './edge-functions.constants';
import { FunctionInvocationsService } from './function-invocations.service';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';

export interface FunctionsCleanupResult {
  secrets: number;
  versions: number;
  functions: number;
  objects: number;
}

/**
 * Removes everything Functions keeps for a project: its secrets, functions, versions and every
 * artefact under `<projectId>/` in the functions bucket. The tables have no foreign key to the
 * project, so the project teardown calls this before it deletes the project row (T4, T10).
 *
 * It runs whatever the gates say: rows written while Functions was on must go even after it is
 * switched off. The rows decide what happens:
 *
 * - No row in any of the three tables (every project while the gates are off): nothing else runs.
 *   Object storage is not called, so a storage outage cannot hold up such a project's delete.
 * - Function or version rows: the artefacts go first, found by prefix, and only then the rows.
 *   A deploy creates the function row before it uploads, and a function row is only ever
 *   soft-deleted outside this method, so any artefact has a row that keeps pointing here until
 *   the artefacts are gone. If storage fails half-way the rows stay, the error is thrown, the
 *   teardown keeps the project in the trash, and the hourly purge's next run lists the prefix
 *   again and finishes.
 * - Only secrets (no function ever deployed, so no artefact can exist): the rows go, storage is
 *   not called.
 *
 * With function rows the project's sandbox is unloaded at the router first (R4b), best effort: a router
 * that cannot be reached does not hold up the delete, the orphan sweep (functions-orphan-sweep.service.ts)
 * finds the pods of projects that no longer exist, and the router reaps idle sandboxes on its own.
 */
@Injectable()
export class EdgeFunctionsCleanupService {
  private readonly logger = new Logger(EdgeFunctionsCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @Optional() private readonly invocations?: FunctionInvocationsService,
    @Optional() @Inject(FUNCTION_RUNTIME) private readonly runtime?: FunctionRuntime,
  ) {}

  async removeProjectData(projectId: string): Promise<FunctionsCleanupResult> {
    if (!projectId) throw new Error('removeProjectData needs a project id');
    const where = { where: { projectId } };
    const [functionRows, versionRows, secretRows] = await Promise.all([
      this.prisma.edgeFunction.count(where),
      this.prisma.edgeFunctionVersion.count(where),
      this.prisma.projectFunctionSecret.count(where),
    ]);
    if (!functionRows && !versionRows && !secretRows) {
      return { secrets: 0, versions: 0, functions: 0, objects: 0 };
    }

    if (functionRows && this.runtime?.unload) {
      await this.runtime
        .unload(projectId)
        .catch((err) => this.logger.warn(`Function sandbox of project ${projectId} not unloaded (the orphan sweep retries): ${err?.message ?? err}`));
    }

    // Artefacts before rows: a failure here leaves the rows that make the next attempt look again.
    let objects = 0;
    if (functionRows || versionRows) objects = await this.removeArtefacts(projectId);

    const [secrets, , versions, functions] = await this.prisma.$transaction([
      this.prisma.projectFunctionSecret.deleteMany(where),
      this.prisma.edgeFunctionSchedule.deleteMany(where),
      this.prisma.edgeFunctionVersion.deleteMany(where),
      this.prisma.edgeFunction.deleteMany(where),
    ]);

    // Event triggers and their queue (Stage 16). The project database, which holds the outbox, goes with the project.
    const p = this.prisma as any;
    await p.edgeFunctionTrigger?.deleteMany(where).catch((err: any) => this.logger.warn(`Function triggers of project ${projectId} not removed: ${err?.message ?? err}`));
    await p.edgeFunctionEvent?.deleteMany(where).catch((err: any) => this.logger.warn(`Function events of project ${projectId} not removed: ${err?.message ?? err}`));

    // Invocation and log rows (retention-bounded, UNLOGGED): best effort, they expire with their partitions anyway.
    if (functionRows && this.invocations) {
      await this.invocations.removeProject(projectId).catch((err) => this.logger.warn(`Function call history of project ${projectId} not removed: ${err?.message ?? err}`));
    }

    // Alert settings (webhook URL and its encrypted signing secret): best effort, one row per project.
    await (this.prisma as any).edgeFunctionAlertSettings
      ?.deleteMany(where)
      .catch((err: any) => this.logger.warn(`Function alert settings of project ${projectId} not removed: ${err?.message ?? err}`));

    const out = { secrets: secrets.count, versions: versions.count, functions: functions.count, objects };
    this.logger.log(
      `Functions data of project ${projectId} removed: ${out.functions} function(s), ${out.versions} version(s), ${out.secrets} secret(s), ${out.objects} object(s)`,
    );
    return out;
  }

  /** Delete every object under `<projectId>/`; throws on any storage failure. */
  private async removeArtefacts(projectId: string): Promise<number> {
    let keys: string[];
    try {
      keys = (await this.storage.listPlatformObjects(FUNCTIONS_BUCKET, `${projectId}/`)).map((o) => o.name);
    } catch (err: any) {
      if (err?.code === 'NoSuchBucket') return 0; // nothing was ever stored on this server
      throw err;
    }
    for (const key of keys) await this.storage.removePlatformObject(FUNCTIONS_BUCKET, key);
    return keys.length;
  }
}
