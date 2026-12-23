import { Injectable, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../../../prisma/prisma.service';
import { RedisService } from '../../../redis/redis.service';
import { IMPORT_QUEUE } from '../../../queue/queue.module';
import { ProjectsService } from '../../../projects/projects.service';
import { ProjectActivityKind, ProjectActivityService } from '../../../projects/project-activity.service';
import { SourceProbeClient } from '../../job/remote-probe';
import { RestCollectionMigrationService, type RestJobData, type RestSourceProfile } from '../rest-collections/rest-migration.service';
import {
  describePocketbaseCredentials,
  deserializePocketbaseCredentials,
  PocketbaseCredentialsError,
  pocketbaseCredentialsFromInput,
  pocketbaseSecrets,
  serializePocketbaseCredentials,
  type PocketbaseCredentials,
} from './pocketbase-credentials';
import { PocketbaseSource, type PocketbaseOpenOptions, type PocketbaseSession } from './pocketbase-source';
import { POCKETBASE_JOB_NAME, POCKETBASE_TEAM_LOCK_SETUP_TTL_S, POCKETBASE_TEAM_LOCK_TTL_S } from './pocketbase-run-keys';

export { POCKETBASE_JOB_NAME };

export type PocketbaseJobData = RestJobData & { kind: 'pocketbase' };

/** A superuser can change everything; PocketBase has no read-only administrator. Shown as a warning, never a refusal. */
export const WRITE_ACCESS_WARNING =
  'A PocketBase superuser can change everything on the server; PocketBase has no read-only administrator. The migration only reads (one sign-in, then GET requests). Create a superuser for the migration and delete it when the copy is done.';

export const POCKETBASE_PROFILE: RestSourceProfile<PocketbaseCredentials> = {
  kind: 'pocketbase',
  label: 'PocketBase',
  importSource: 'POCKETBASE',
  jobName: POCKETBASE_JOB_NAME,
  route: '/projects/migrate/pocketbase',
  capEnv: 'MIGRATION_POCKETBASE_MAX_SOURCE_BYTES',
  strategy: 'PocketBase REST',
  activity: {
    completed: ProjectActivityKind.POCKETBASE_MIGRATION_COMPLETED,
    failed: ProjectActivityKind.POCKETBASE_MIGRATION_FAILED,
    cancelled: ProjectActivityKind.POCKETBASE_MIGRATION_CANCELLED,
  },
  writeWarning: WRITE_ACCESS_WARNING,
  lockTtlS: POCKETBASE_TEAM_LOCK_TTL_S,
  lockSetupTtlS: POCKETBASE_TEAM_LOCK_SETUP_TTL_S,
  credentials: {
    fromInput: pocketbaseCredentialsFromInput,
    serialize: serializePocketbaseCredentials,
    deserialize: deserializePocketbaseCredentials,
    describe: describePocketbaseCredentials,
    secrets: pocketbaseSecrets,
    target: (c) => `${c.host}:${c.port}`,
    host: (c) => c.host,
    user: (c) => c.email ?? 'superuser token',
    trusted: (c) => c.tls.trustCertificate === true,
    isInputError: (err) => err instanceof PocketbaseCredentialsError,
  },
};

/**
 * PocketBase into a new project's PostgreSQL database (target RELATIONAL, no proposal step): the shared flow of the
 * REST sources (rest-collections/rest-migration.service.ts) with the PocketBase session.
 */
@Injectable()
export class PocketbaseMigrationService extends RestCollectionMigrationService<PocketbaseCredentials> {
  /** Test seam: options for the source sessions. */
  protected sourceOptions: PocketbaseOpenOptions = {};

  constructor(
    projectsService: ProjectsService,
    prisma: PrismaService,
    activity: ProjectActivityService,
    @InjectQueue(IMPORT_QUEUE) queue: Queue,
    @Optional() redis?: RedisService,
    @Optional() probe?: SourceProbeClient,
  ) {
    super(POCKETBASE_PROFILE, projectsService, prisma, activity, queue, redis, probe);
  }

  protected async openSession(creds: PocketbaseCredentials): Promise<PocketbaseSession> {
    return new PocketbaseSource(this.sourceOptions).open(creds, this.sourceDialer);
  }
}
