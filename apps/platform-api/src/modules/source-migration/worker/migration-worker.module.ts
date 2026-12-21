import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import configuration from '../../../config/configuration';
import { PrismaModule } from '../../../prisma/prisma.module';
import { RedisModule } from '../../redis/redis.module';
import { QueueModule } from '../../queue/queue.module';
import { ImportProcessor } from '../../queue/import.processor';
import { SupabaseImportService } from '../../projects/supabase-import.service';
import { SupabaseImportKeysService } from '../../projects/supabase-import-keys.service';
import { ImportedPasswordService } from '../../projects/imported-password.service';
import { ProjectsService } from '../../projects/projects.service';
import { ProjectActivityService } from '../../projects/project-activity.service';
import { ProjectProvisioningService } from '../../projects/project-provisioning.service';
import { ProjectReadonlyRoleService } from '../../projects/project-readonly-role.service';
import { ProjectExtraRoleService } from '../../projects/project-extra-role.service';
import { FirestoreMigrationService } from '../sources/firestore/firestore-migration.service';
import { PostgresMigrationService } from '../sources/postgres/postgres-migration.service';
import { MongoMigrationService } from '../sources/mongodb/mongodb-migration.service';
import { MysqlMigrationService } from '../sources/mysql/mysql-migration.service';
import { CouchbaseMigrationService } from '../sources/couchbase/couchbase-migration.service';
import { MssqlMigrationService } from '../sources/mssql/mssql-migration.service';
import { PocketbaseMigrationService } from '../sources/pocketbase/pocketbase-migration.service';
import { AppwriteMigrationService } from '../sources/appwrite/appwrite-migration.service';
import { KeycloakAdminService } from '../../auth/keycloak-admin.service';
import { StorageService } from '../../storage/storage.service';
import { StorageCatalogService } from '../../storage/storage-catalog.service';
import { BucketLimitsService } from '../../storage/bucket-limits.service';
import { ProjectRlsRunner } from '../../project-db/project-rls-runner';
import { QuotaService } from '../../billing/quota.service';
import { UsageService } from '../../billing/usage.service';
import { PgBouncerService } from '../../pgbouncer/pgbouncer.service';
import { InfrastructureService } from '../../infrastructure/infrastructure.service';
import { DataEngineService } from '../../data-engine/data-engine.service';
import { RealtimeEventsService } from '../../../common/realtime/realtime-events.service';
import { RealtimeStreamService } from '../../../common/realtime/realtime-stream.service';
import { DashboardFanoutService } from '../../../common/realtime/dashboard-fanout.service';
import { SchemaIndexerService } from '../../embedding/schema-indexer.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { EmbeddingProviderService } from '../../embedding/providers/embedding-provider.service';
import { VectorStoreService } from '../../embedding/vector-store.service';
import { RealtimeDataService } from '../../realtime-data/realtime-data.service';
import { WalPublicationService } from '../../realtime-data/wal/wal-publication.service';
import { WalGatesService } from '../../realtime-data/wal/wal-gates.service';
import { FeatureFlagsService } from '../../features/feature-flags.service';
import { EntitlementService } from '../../entitlement/entitlement.service';
import { BootTaskService } from '../../cluster/boot-task.service';
import { MigrationRealtimeBindings } from './migration-realtime-bindings';
import { MigrationWorkerHealthController } from './migration-worker-health.controller';
import { SourceProbeProcessor } from '../job/source-probe.processor';

/**
 * The migration worker's whole application (MIGRATION_WORKER=only): the import queue's consumer and exactly what
 * it needs, plus `GET /api/health`. Built from providers, not feature modules, so nothing else comes along: no
 * public routes, no other queue consumer (the only `@Processor` here is `ImportProcessor`), no ScheduleModule (the
 * `@Cron` methods on UsageService, StorageService and ProjectsService stay inert) and no cron-leader election (the
 * worker must never take the lease from the api pods).
 *
 * Providers here that have api boot work skip it in this process (`isMigrationWorkerProcess()`): PrismaService
 * (credential backfill), KeycloakAdminService (platform start-up steps), PgBouncerService (config writer and
 * reconcile loop), InfrastructureService (Docker connect and reconcile), DataEngineService (engine start),
 * StorageService (listing closure, store probe, usage pass), VectorStoreService (store DDL), ProjectsService
 * (read-only role repair) and DashboardFanoutService (subscriber; it still publishes).
 *
 * What stays on: SupabaseImportService's lock-aware boot sweep of orphaned jobs and its queue health monitor,
 * ProjectRlsRunner's idle-pool sweep, and the consumer itself.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    PrismaModule,
    RedisModule,
    QueueModule,
    HttpModule.register({ timeout: 60000 }),
  ],
  controllers: [MigrationWorkerHealthController],
  providers: [
    // The consumers and the job code.
    ImportProcessor,
    // Source checks the api hands over (MIGRATION_WORKER=off on the api): MongoDB and PostgreSQL validate, the
    // MongoDB start check. Keeps the heartbeat the api reads before it queues one.
    SourceProbeProcessor,
    SupabaseImportService,
    SupabaseImportKeysService,
    ImportedPasswordService,
    FirestoreMigrationService,
    // PostgreSQL source (job name postgres-import): ProjectsService, PrismaService, ProjectActivityService, the import
    // queue and RedisService (team lock, shared cancel flag), all listed here already. No start-up hook.
    PostgresMigrationService,
    // MongoDB source (job name mongodb-import): the same providers, plus RealtimeDataService (the bindings stand-in
    // below) for the realtime binding of each migrated collection. No start-up hook.
    MongoMigrationService,
    // MySQL source (job name mysql-import): the same providers as the PostgreSQL source. No start-up hook.
    MysqlMigrationService,
    // SQL Server source (job name mssql-import): the same providers as the PostgreSQL source. No start-up hook.
    MssqlMigrationService,
    // PocketBase source (job name pocketbase-import): the same providers as the PostgreSQL source. No start-up hook.
    PocketbaseMigrationService,
    // Appwrite source (job name appwrite-import): the same providers as the PostgreSQL source. No start-up hook.
    AppwriteMigrationService,
    // Couchbase source (job name couchbase-import): the MongoDB source's providers. No start-up hook.
    CouchbaseMigrationService,
    // Destination writers: project database, auth realm, object store, activity log.
    ProjectsService,
    ProjectProvisioningService,
    ProjectReadonlyRoleService,
    ProjectExtraRoleService,
    KeycloakAdminService,
    StorageService,
    StorageCatalogService,
    BucketLimitsService,
    ProjectRlsRunner,
    QuotaService,
    UsageService,
    ProjectActivityService,
    RealtimeEventsService,
    RealtimeStreamService,
    DashboardFanoutService,
    SchemaIndexerService,
    EmbeddingService,
    EmbeddingProviderService,
    VectorStoreService,
    { provide: RealtimeDataService, useClass: MigrationRealtimeBindings },
    WalPublicationService,
    WalGatesService,
    FeatureFlagsService,
    EntitlementService,
    // Required by ProjectsService's constructor; their boot work is off here.
    PgBouncerService,
    InfrastructureService,
    DataEngineService,
    BootTaskService,
  ],
})
export class MigrationWorkerModule {}
