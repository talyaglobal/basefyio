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
  describeAppwriteCredentials,
  deserializeAppwriteCredentials,
  AppwriteCredentialsError,
  appwriteCredentialsFromInput,
  appwriteSecrets,
  serializeAppwriteCredentials,
  type AppwriteCredentials,
} from './appwrite-credentials';
import { AppwriteSource, type AppwriteOpenOptions, type AppwriteSession } from './appwrite-source';
import { APPWRITE_JOB_NAME, APPWRITE_TEAM_LOCK_SETUP_TTL_S, APPWRITE_TEAM_LOCK_TTL_S } from './appwrite-run-keys';

export { APPWRITE_JOB_NAME };

export type AppwriteJobData = RestJobData & { kind: 'appwrite' };

/** basefyio cannot read an API key's scopes with read scopes alone. Shown as a warning, never a refusal. */
export const WRITE_ACCESS_WARNING =
  "basefyio cannot see this API key's scopes. Give the key read scopes only (databases.read, collections.read, attributes.read, documents.read); the migration only sends GET requests. Delete the key when the copy is done.";

export const APPWRITE_PROFILE: RestSourceProfile<AppwriteCredentials> = {
  kind: 'appwrite',
  label: 'Appwrite',
  importSource: 'APPWRITE',
  jobName: APPWRITE_JOB_NAME,
  route: '/projects/migrate/appwrite',
  capEnv: 'MIGRATION_APPWRITE_MAX_SOURCE_BYTES',
  strategy: 'Appwrite REST',
  activity: {
    completed: ProjectActivityKind.APPWRITE_MIGRATION_COMPLETED,
    failed: ProjectActivityKind.APPWRITE_MIGRATION_FAILED,
    cancelled: ProjectActivityKind.APPWRITE_MIGRATION_CANCELLED,
  },
  writeWarning: WRITE_ACCESS_WARNING,
  lockTtlS: APPWRITE_TEAM_LOCK_TTL_S,
  lockSetupTtlS: APPWRITE_TEAM_LOCK_SETUP_TTL_S,
  credentials: {
    fromInput: appwriteCredentialsFromInput,
    serialize: serializeAppwriteCredentials,
    deserialize: deserializeAppwriteCredentials,
    describe: describeAppwriteCredentials,
    secrets: appwriteSecrets,
    target: (c) => `${c.host}:${c.port}`,
    host: (c) => c.host,
    user: (c) => c.projectId,
    trusted: (c) => c.tls.trustCertificate === true,
    isInputError: (err) => err instanceof AppwriteCredentialsError,
  },
};

/**
 * Appwrite databases into a new project's PostgreSQL database (target RELATIONAL, no proposal step): the shared flow of the
 * REST sources (rest-collections/rest-migration.service.ts) with the Appwrite session.
 */
@Injectable()
export class AppwriteMigrationService extends RestCollectionMigrationService<AppwriteCredentials> {
  /** Test seam: options for the source sessions. */
  protected sourceOptions: AppwriteOpenOptions = {};

  constructor(
    projectsService: ProjectsService,
    prisma: PrismaService,
    activity: ProjectActivityService,
    @InjectQueue(IMPORT_QUEUE) queue: Queue,
    @Optional() redis?: RedisService,
    @Optional() probe?: SourceProbeClient,
  ) {
    super(APPWRITE_PROFILE, projectsService, prisma, activity, queue, redis, probe);
  }

  protected async openSession(creds: AppwriteCredentials): Promise<AppwriteSession> {
    return new AppwriteSource(this.sourceOptions).open(creds, this.sourceDialer);
  }
}
