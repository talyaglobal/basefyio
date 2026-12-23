import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { LiveChangeInterceptor } from './common/realtime/live-change.interceptor';
import { ThrottlerModule } from '@nestjs/throttler';
import { ProxyThrottlerGuard } from './common/guards/proxy-throttler.guard';
import { UsageTrackingMiddleware } from './common/middleware/usage-tracking.middleware';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { GuardsModule } from './common/guards/guards.module';
import { AuditLogInterceptor } from './common/interceptors/audit-log.interceptor';
import { QueueModule } from './modules/queue/queue.module';
import { EntitlementModule } from './modules/entitlement/entitlement.module';
import { FlowsModule } from './modules/flows/flows.module';
import { BlueprintModule } from './modules/blueprint/blueprint.module';
import { CodefyioModule } from './codefyio/codefyio.module';
import { ApiTokensModule } from './modules/api-tokens/api-tokens.module';
import { MigrationModule } from './modules/migrations/migration.module';
import { EmailModule } from './modules/email/email.module';
import { AnnouncementMailModule } from './modules/announcement-mail/announcement-mail.module';
import { AuthModule } from './modules/auth/auth.module';
import { AccountExportModule } from './modules/account-export/account-export.module';
import { TeamsModule } from './modules/teams/teams.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { FeaturesModule } from './modules/features/features.module';
import { PlatformStatusModule } from './modules/platform-status/platform-status.module';
import { CapacityModule } from './modules/capacity/capacity.module';
import { AdmissionModule } from './modules/admission/admission.module';
import { UsageMeteringModule } from './modules/billing/usage-metering.module';
import { MessageBusModule } from './modules/message-bus/message-bus.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { SqlModule } from './modules/sql/sql.module';
import { McpModule } from './modules/mcp/mcp.module';
import { StorageModule } from './modules/storage/storage.module';
import { StorageFacadeModule } from './modules/storage-facade/storage-facade.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { CareersModule } from './modules/careers/careers.module';
import { EnterpriseModule } from './modules/enterprise/enterprise.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PgBouncerModule } from './modules/pgbouncer/pgbouncer.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { TsmartIntegrationModule } from './modules/integrations/tsmart/tsmart-integration.module';
import { TeamIntegrationsModule } from './modules/team-integrations/team-integrations.module';
import { RedisModule } from './modules/redis/redis.module';
import { RedisService } from './modules/redis/redis.service';
import { RedisThrottlerStorage } from './common/throttling/redis-throttler-storage';
import { AiModule } from './modules/ai/ai.module';
import { NetworkRestrictionsModule } from './modules/network-restrictions/network-restrictions.module';
import { DbCertificatesModule } from './modules/db-certificates/db-certificates.module';
import { CustomDomainsModule } from './modules/custom-domains/custom-domains.module';
import { EdgeFunctionsModule } from './modules/edge-functions/edge-functions.module';
import { StripeModule } from './modules/stripe/stripe.module';
import { BillingModule } from './modules/billing/billing.module';
import { QuickbooksModule } from './modules/quickbooks/quickbooks.module';
import { ManagementModule } from './modules/management/management.module';
import { RootConsoleModule } from './modules/root-console/root-console.module';
import { HealthController } from './modules/health/health.controller';
import { HealthDetailsController } from './modules/health/health-details.controller';
import { HealthService } from './modules/health/health.service';
import { MetricsCollectorService } from './modules/health/metrics-collector.service';
import {
  MetricsController,
  MetricsInterceptor,
} from './modules/health/metrics.controller';
import { MetricsModule } from './modules/health/metrics.module';
import { AuditSinkModule } from './common/audit/audit-sink.module';
import { DbLoadModule } from './common/db/db-load.module';
import { ClusterModule } from './modules/cluster/cluster.module';
import { InfrastructureModule } from './modules/infrastructure/infrastructure.module';
import { ComputeWorkerModule } from './modules/infrastructure/compute/compute-worker.module';
import { inlineComputeWorker } from './modules/infrastructure/compute/compute-settings';
import { ObservabilityModule } from './modules/observability/observability.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { RealtimeDataModule } from './modules/realtime-data/realtime-data.module';
import { MarketingInsightsModule } from './modules/marketing-insights/marketing-insights.module';
import { MarketingAgencyModule } from './modules/marketing-agency/marketing-agency.module';
import { DataImportModule } from './modules/data-import/data-import.module';
import { EmbeddingModule } from './modules/embedding/embedding.module';
import { SearchModule } from './modules/search/search.module';
import { RecommendationModule } from './modules/recommendation/recommendation.module';
import { TenantEmbeddingModule } from './modules/tenant-embedding/tenant-embedding.module';
import { DataEngineModule } from './modules/data-engine/data-engine.module';
import { DocstoreBackupModule } from './modules/docstore-backup/docstore-backup.module';
import { DataQueryModule } from './modules/data-query/data-query.module';
import { DataStructuresModule } from './modules/data-structures/data-structures.module';
import { AdvisorsModule } from './modules/advisors/advisors.module';
import { ProvisioningModule } from './modules/provisioning/provisioning.module';
import { DrizzleModule } from './db/drizzle/drizzle.module';
import { RagModule } from './modules/rag/rag.module';
import { AiChatModule } from './modules/ai-chat/ai-chat.module';
import { AgentModule } from './modules/agent/agent.module';
import { MobileModule } from './modules/mobile/mobile.module';
import { PlatformAlertsModule } from './modules/platform-alerts/platform-alerts.module';
import configuration from './config/configuration';
import { TraceIdMiddleware } from './common/middleware/trace-id.middleware';
import { TokenContextMiddleware } from './common/request-context/token-context';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    ScheduleModule.forRoot(),
    // The audit interceptor raises root-console alerts for the audit domain events.
    PlatformAlertsModule,
    // App-level IP rate limiting (defense in depth against brute-force / DoS).
    // Generous default so legit dashboard/API use is unaffected; the high-volume
    // anonymous data API (rest/v1) is exempt via @SkipThrottle on its controllers.
    // Limits are counted in Redis so every replica shares one bucket per
    // client; the storage falls back to memory while Redis is unreachable.
    ThrottlerModule.forRootAsync({
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        throttlers: [{ ttl: 60_000, limit: 300 }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    PrismaModule,
    GuardsModule,
    // Registered before anything that (transitively) imports ProjectsModule —
    // Flows, Blueprint, Codefyio, Migration, Sql all do. ProjectsModule's
    // PublicApiController serves `rest/v1/:table`, and Nest matches routes in
    // module-scan order, so a later `POST/DELETE rest/v1/embeddings` would be
    // taken as a table named "embeddings" ("Table not found").
    TenantEmbeddingModule,
    QueueModule,
    EntitlementModule,
    FlowsModule,
    BlueprintModule,
    CodefyioModule,
    ApiTokensModule,
    MigrationModule,
    EmailModule,
    AuthModule,
    // "Download my data": a platform user's own account data as a ZIP (GDPR Art. 15/20).
    AccountExportModule,
    // Product news digest mail; off unless ANNOUNCEMENT_MAIL_ENABLED and ANNOUNCEMENT_MAIL_MODE say otherwise.
    AnnouncementMailModule,
    TeamsModule,
    OrganizationsModule,
    FeaturesModule,
    PlatformStatusModule,
    CapacityModule,
    AdmissionModule,
    // Global: monthly active users are counted by the API-key guard and the sign-in path.
    UsageMeteringModule,
    MessageBusModule,
    ProjectsModule,
    SqlModule,
    McpModule,
    StorageModule,
    // Supabase-compatible `storage/v1` surface over StorageModule.
    StorageFacadeModule,
    FeedbackModule,
    CareersModule,
    EnterpriseModule,
    NotificationsModule,
    PgBouncerModule,
    IntegrationsModule,
    TsmartIntegrationModule,
    TeamIntegrationsModule,
    RedisModule,
    AiModule,
    NetworkRestrictionsModule,
    DbCertificatesModule,
    CustomDomainsModule,
    EdgeFunctionsModule,
    StripeModule,
    BillingModule,
    QuickbooksModule,
    ManagementModule,
    RootConsoleModule,
    InfrastructureModule,
    // Tests only: the API runs compute jobs itself (COMPUTE_WORKER=inline with DEDICATED_DB_DRIVER=kubernetes).
    // Otherwise only the separate compute worker process does (COMPUTE_WORKER=only, boot-mode.ts).
    ...(inlineComputeWorker() ? [ComputeWorkerModule] : []),
    ObservabilityModule,
    RealtimeModule,
    RealtimeDataModule,
    MarketingInsightsModule,
    MarketingAgencyModule,
    DataImportModule,
    EmbeddingModule,
    SearchModule,
    RecommendationModule,
    DataEngineModule,
    DocstoreBackupModule,
    DataQueryModule,
    DataStructuresModule,
    AdvisorsModule,
    ProvisioningModule,
    DrizzleModule,
    RagModule,
    AgentModule,
    AiChatModule,
    // The mobile apps' versioned surface; every route answers 404 unless MOBILE_API_ENABLED=true.
    MobileModule,
    // Global: anything may count an event.
    MetricsModule,
    // Global: audit rows are forwarded to the operator's log pipeline (off unless configured).
    AuditSinkModule,
    // Global: batched audit writes and the API-key cache (platform DB load, 2026-12-07).
    DbLoadModule,
    // Global: one replica owns the scheduled jobs; health and metrics report which.
    ClusterModule,
  ],
  controllers: [HealthController, HealthDetailsController, MetricsController],
  providers: [
    HealthService,
    MetricsCollectorService,
    { provide: APP_INTERCEPTOR, useClass: AuditLogInterceptor },
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
    { provide: APP_INTERCEPTOR, useClass: LiveChangeInterceptor },
    { provide: APP_GUARD, useClass: ProxyThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TokenContextMiddleware, TraceIdMiddleware, UsageTrackingMiddleware).forRoutes('*');
  }
}
