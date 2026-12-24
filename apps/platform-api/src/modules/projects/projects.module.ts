import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ProjectProvisioningGateInterceptor } from './project-provisioning-gate';
import { HttpModule } from '@nestjs/axios';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { RealmReferenceRepairService } from './realm-reference-repair.service';
import { ProjectDataController } from './project-data.controller';
import { ProjectDatabaseController } from './project-database.controller';
import { ProjectDatabaseService } from './project-database.service';
import { ProjectProvisioningService } from './project-provisioning.service';
import { ProjectReadonlyRoleService } from './project-readonly-role.service';
import { ProjectExtraRoleService } from './project-extra-role.service';
import { ExtraRoleDriftService } from './extra-role-drift.service';
import { ProjectPoliciesController } from './project-policies.controller';
import { ProjectPoliciesService } from './project-policies.service';
import { ProjectDataService } from './project-data.service';
import { ProjectAuthController } from './project-auth.controller';
import { ProjectApiKeysController } from './project-api-keys.controller';
import { ProjectApiKeysService } from './project-api-keys.service';
import { ProjectSecretsService } from './project-secrets.service';
import { ProjectAuthConfigService } from './project-auth-config.service';
import { ProjectCaptchaService } from './project-captcha.service';
import { ProjectPasskeyService } from './project-passkey.service';
import { ProjectSdkAuthController } from './project-sdk-auth.controller';
import { ProjectOAuthCallbackController } from './project-oauth-callback.controller';
import { ProjectMagicLinkController } from './project-magic-link.controller';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { SupabaseAuthCompatController } from './supabase-auth-compat.controller';
import { SupabaseAuthOpenController } from './supabase-auth-open.controller';
import { AuthBanExpiryService } from './auth-ban-expiry.service';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';
import { ProjectJwtVerifier } from '../../common/auth/project-jwt-verifier';
import { ProjectMfaService } from './project-mfa.service';
import { ImportedPasswordService } from './imported-password.service';
import { ProjectAnonymousAuthService } from './project-anonymous-auth.service';
import { PublicApiController } from './public-api.controller';
import { PublicApiService } from './public-api.service';
import { SupabaseImportService } from './supabase-import.service';
import { SupabaseImportKeysService } from './supabase-import-keys.service';
import { ImportProcessor } from '../queue/import.processor';
import { migrationConsumers } from '../source-migration/worker/migration-worker-mode';
import { FirestoreMigrationController } from '../source-migration/sources/firestore/firestore-migration.controller';
import { FirestoreMigrationService } from '../source-migration/sources/firestore/firestore-migration.service';
import { PostgresMigrationController } from '../source-migration/sources/postgres/postgres-migration.controller';
import { PostgresMigrationService } from '../source-migration/sources/postgres/postgres-migration.service';
import { MongoMigrationController } from '../source-migration/sources/mongodb/mongodb-migration.controller';
import { MysqlMigrationController } from '../source-migration/sources/mysql/mysql-migration.controller';
import { MysqlMigrationService } from '../source-migration/sources/mysql/mysql-migration.service';
import { MssqlMigrationController } from '../source-migration/sources/mssql/mssql-migration.controller';
import { MssqlMigrationService } from '../source-migration/sources/mssql/mssql-migration.service';
import { PocketbaseMigrationController } from '../source-migration/sources/pocketbase/pocketbase-migration.controller';
import { AppwriteMigrationController } from '../source-migration/sources/appwrite/appwrite-migration.controller';
import { PocketbaseMigrationService } from '../source-migration/sources/pocketbase/pocketbase-migration.service';
import { AppwriteMigrationService } from '../source-migration/sources/appwrite/appwrite-migration.service';
import { CouchbaseMigrationController } from '../source-migration/sources/couchbase/couchbase-migration.controller';
import { CouchbaseMigrationService } from '../source-migration/sources/couchbase/couchbase-migration.service';
import { MongoMigrationService } from '../source-migration/sources/mongodb/mongodb-migration.service';
import { SourceProbeClient } from '../source-migration/job/remote-probe';
import { EmailProcessor } from '../queue/email.processor';
import { ExportProcessor } from '../queue/export.processor';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { InfrastructureModule } from '../infrastructure/infrastructure.module';
import { StorageModule } from '../storage/storage.module';
import { FoldersController, TagsController } from './folders-tags.controller';
import { FoldersTagsService } from './folders-tags.service';
import { ProjectOverviewController } from './project-overview.controller';
import { ProjectOverviewService } from './project-overview.service';
import { ProjectActivityModule } from './project-activity.module';
import { ProjectExportService } from './project-export.service';
import { ProjectPitrService } from './project-pitr.service';
import { PitrRestoreJobsService } from './pitr-restore-jobs.service';
import { PitrClusterService } from './pitr-cluster/pitr-cluster.service';
import { ProjectSleepService } from './project-sleep.service';
import { ProjectTrashNoticeService } from './project-trash-notice.service';
import { PlatformAlertsModule } from '../platform-alerts/platform-alerts.module';
import { ProjectArchiveImportService } from './project-archive-import.service';
import { CollectionController } from './collection.controller';
import { CollectionService } from './collection.service';
import { PublicCollectionApiController } from './public-collection-api.controller';
import { PublicCollectionApiService } from './public-collection-api.service';
import { BackupOffsiteService } from './backups/backup-offsite.service';
import { BackupVerificationService } from './backups/backup-verification.service';
import { ProjectBackupsController } from './backups/project-backups.controller';
import { ProjectBranchService } from './branches/project-branch.service';
import { ProjectBranchesController } from './branches/project-branches.controller';
import { ProjectAuthUsersService } from './project-auth-users.service';
import { ProjectDbModule } from '../project-db/project-db.module';
import { EdgeFunctionsModule } from '../edge-functions/edge-functions.module';
import { DbCertificatesModule } from '../db-certificates/db-certificates.module';

@Module({
  imports: [
    AuthModule,
    BillingModule,
    InfrastructureModule,
    HttpModule.register({ timeout: 60000 }),
    StorageModule,
    ProjectActivityModule,
    PlatformAlertsModule,
    ProjectDbModule,
    EdgeFunctionsModule,
    DbCertificatesModule,
  ],
  controllers: [
    FirestoreMigrationController,
    PostgresMigrationController,
    MongoMigrationController,
    MysqlMigrationController,
    MssqlMigrationController,
    PocketbaseMigrationController,
    AppwriteMigrationController,
    CouchbaseMigrationController,
    ProjectsController,
    ProjectDataController,
    ProjectDatabaseController,
    ProjectPoliciesController,
    ProjectAuthController,
    ProjectApiKeysController,
    ProjectSdkAuthController,
    ProjectOAuthCallbackController,
    ProjectMagicLinkController,
    SupabaseAuthCompatController,
    SupabaseAuthOpenController,
    PublicApiController,
    CollectionController,
    PublicCollectionApiController,
    FoldersController,
    TagsController,
    ProjectBackupsController,
    ProjectBranchesController,
    ProjectOverviewController,
  ],
  providers: [
    // #331: a project still being set up (or whose setup failed) answers 409 on its routes.
    { provide: APP_INTERCEPTOR, useClass: ProjectProvisioningGateInterceptor },
    ProjectApiKeysService,
    ProjectSecretsService,
    ProjectDatabaseService,
    ProjectProvisioningService,
    ProjectReadonlyRoleService,
    ProjectExtraRoleService,
    ExtraRoleDriftService,
    ProjectPoliciesService,
    ProjectsService,
    ProjectDataService,
    ProjectAuthConfigService,
    ProjectCaptchaService,
    ProjectPasskeyService,
    ProjectSdkAuthService,
    AuthBanExpiryService,
    SupabaseAuthCompatService,
    ProjectJwtVerifier,
    ProjectMfaService,
    ImportedPasswordService,
    ProjectAnonymousAuthService,
    PublicApiService,
    CollectionService,
    PublicCollectionApiService,
    SupabaseImportService,
    SupabaseImportKeysService,
    ProjectExportService,
    ProjectPitrService,
    PitrRestoreJobsService,
    PitrClusterService,
    ProjectSleepService,
    ProjectTrashNoticeService,
    ProjectArchiveImportService,
    // The import queue's consumer; left out with MIGRATION_WORKER=off, where the migration worker runs the jobs.
    ...migrationConsumers([ImportProcessor]),
    FirestoreMigrationService,
    PostgresMigrationService,
    MongoMigrationService,
    MysqlMigrationService,
    MssqlMigrationService,
    PocketbaseMigrationService,
    AppwriteMigrationService,
    CouchbaseMigrationService,
    // Hands source checks to the migration worker when this api runs with MIGRATION_WORKER=off.
    SourceProbeClient,
    ExportProcessor,
    EmailProcessor,
    FoldersTagsService,
    RealmReferenceRepairService,
    BackupOffsiteService,
    BackupVerificationService,
    ProjectBranchService,
    ProjectAuthUsersService,
    ProjectOverviewService,
  ],
  exports: [ProjectsService, ProjectDataService, CollectionService, ProjectDatabaseService, ProjectSleepService],
})
export class ProjectsModule {}
