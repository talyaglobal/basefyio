import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { FUNCTIONS_BUCKET } from './edge-functions.constants';

/**
 * Removes everything Functions keeps for a project: its secrets, functions, versions and every
 * artefact under `<projectId>/` in the functions bucket. The tables have no foreign key to the
 * project, so the project teardown calls this before it deletes the project row (T4, T10).
 *
 * It runs whatever the gates say: rows written while Functions was on must go even after it is
 * switched off. Rows go first (the secrets are the sensitive part), then the objects, found by
 * prefix so a retry finds whatever a failed run left. Any failure throws, so the teardown keeps
 * the project in the trash and the hourly purge tries again.
 */
@Injectable()
export class EdgeFunctionsCleanupService {
  private readonly logger = new Logger(EdgeFunctionsCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async removeProjectData(projectId: string): Promise<{ secrets: number; versions: number; functions: number; objects: number }> {
    if (!projectId) throw new Error('removeProjectData needs a project id');
    const [secrets, versions, functions] = await this.prisma.$transaction([
      this.prisma.projectFunctionSecret.deleteMany({ where: { projectId } }),
      this.prisma.edgeFunctionVersion.deleteMany({ where: { projectId } }),
      this.prisma.edgeFunction.deleteMany({ where: { projectId } }),
    ]);

    let keys: string[];
    try {
      keys = (await this.storage.listPlatformObjects(FUNCTIONS_BUCKET, `${projectId}/`)).map((o) => o.name);
    } catch (err: any) {
      if (err?.code === 'NoSuchBucket') keys = []; // Functions never stored anything on this server
      else throw err;
    }
    for (const key of keys) await this.storage.removePlatformObject(FUNCTIONS_BUCKET, key);

    const out = { secrets: secrets.count, versions: versions.count, functions: functions.count, objects: keys.length };
    if (out.secrets || out.versions || out.functions || out.objects) {
      this.logger.log(
        `Functions data of project ${projectId} removed: ${out.functions} function(s), ${out.versions} version(s), ${out.secrets} secret(s), ${out.objects} object(s)`,
      );
    }
    return out;
  }
}
