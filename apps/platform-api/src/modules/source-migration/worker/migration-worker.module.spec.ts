import { Test, TestingModule } from '@nestjs/testing';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import { SchedulerRegistry } from '@nestjs/schedule';
import {
  BILLING_QUEUE,
  DATA_IMPORT_QUEUE,
  DATA_VECTOR_QUEUE,
  EMAIL_QUEUE,
  EMBEDDING_QUEUE,
  EXPORT_QUEUE,
  FLOW_QUEUE,
  IMPORT_QUEUE,
  MIGRATION_PROBE_QUEUE,
  RAG_INDEX_QUEUE,
  TENANT_EMBEDDING_QUEUE,
} from '../../queue/queue.module';
import { SourceProbeProcessor } from '../job/source-probe.processor';
import { ImportProcessor } from '../../queue/import.processor';
import { MigrationWorkerModule } from './migration-worker.module';
import { MigrationWorkerHealthController } from './migration-worker-health.controller';
import { MigrationRealtimeBindings } from './migration-realtime-bindings';
import { RealtimeDataService } from '../../realtime-data/realtime-data.service';
import { PostgresMigrationService, POSTGRES_JOB_NAME } from '../sources/postgres/postgres-migration.service';
import { MongoMigrationService, MONGODB_JOB_NAME } from '../sources/mongodb/mongodb-migration.service';

/**
 * MIGRATION_WORKER=only boots MigrationWorkerModule. Compiled here (no init, so nothing connects) to prove what the
 * worker process contains: one queue consumer, one route, no scheduler, none of the api's boot jobs.
 */
const QUEUES = [
  IMPORT_QUEUE,
  EMAIL_QUEUE,
  EXPORT_QUEUE,
  BILLING_QUEUE,
  DATA_IMPORT_QUEUE,
  EMBEDDING_QUEUE,
  RAG_INDEX_QUEUE,
  TENANT_EMBEDDING_QUEUE,
  FLOW_QUEUE,
  DATA_VECTOR_QUEUE,
  MIGRATION_PROBE_QUEUE,
];

/** Providers whose own lifecycle hooks run in the worker; each api-only one is gated (see the gates spec). */
const EXPECTED_HOOKED = [
  'DashboardFanoutService',
  'DataEngineService',
  'InfrastructureService',
  'KeycloakAdminService',
  'PgBouncerService',
  'PrismaService',
  'ProjectsService',
  'RedisService',
  // The probe heartbeat (source-migration/job/remote-probe.ts).
  'SourceProbeProcessor',
  'StorageService',
  'SupabaseImportService',
  'VectorStoreService',
];

describe('MigrationWorkerModule (MIGRATION_WORKER=only)', () => {
  let moduleRef: TestingModule;
  let discovery: DiscoveryService;

  beforeAll(async () => {
    let builder = Test.createTestingModule({ imports: [MigrationWorkerModule, DiscoveryModule] });
    for (const q of QUEUES) builder = builder.overrideProvider(getQueueToken(q)).useValue({ name: q });
    moduleRef = await builder.compile();
    discovery = moduleRef.get(DiscoveryService);
  });

  const instances = () =>
    discovery
      .getProviders()
      .filter((w) => w.metatype && typeof w.metatype === 'function' && w.instance)
      .map((w) => ({ name: (w.metatype as Function).name, metatype: w.metatype as Function, instance: w.instance }));

  it('has exactly two queue consumers: the import queue and the source probe queue', () => {
    const consumers = instances().filter((p) => Reflect.getMetadata('bullmq:processor_metadata', p.metatype));
    expect(consumers.map((c) => c.name).sort()).toEqual(['ImportProcessor', 'SourceProbeProcessor']);
    expect(Reflect.getMetadata('bullmq:processor_metadata', ImportProcessor)).toEqual(
      expect.objectContaining({ name: IMPORT_QUEUE }),
    );
    expect(Reflect.getMetadata('bullmq:processor_metadata', SourceProbeProcessor)).toEqual(
      expect.objectContaining({ name: MIGRATION_PROBE_QUEUE }),
    );
  });

  it('gives the probe consumer both source services', () => {
    const probe = moduleRef.get(SourceProbeProcessor) as any;
    expect(probe.mongodb).toBe(moduleRef.get(MongoMigrationService));
    expect(probe.postgres).toBe(moduleRef.get(PostgresMigrationService));
  });

  it('serves no route but the health check', () => {
    const controllers = discovery.getControllers().map((w) => w.metatype);
    expect(controllers).toEqual([MigrationWorkerHealthController]);
  });

  it('has no scheduler and no cron-leader election', () => {
    expect(() => moduleRef.get(SchedulerRegistry, { strict: false })).toThrow();
    const names = instances().map((p) => p.name);
    expect(names).not.toContain('CronLeaderService');
    expect(names).not.toContain('SchedulerOrchestrator');
  });

  it('contains none of the api boot sweeps, schedulers or other consumers', () => {
    const names = new Set(instances().map((p) => p.name));
    for (const absent of [
      'PitrRestoreJobsService',
      'ProjectPitrService',
      'PitrClusterService',
      'ProjectSleepService',
      'ProjectTrashNoticeService',
      'BackupOffsiteService',
      'BackupVerificationService',
      'RealmReferenceRepairService',
      'PaymentProbeService',
      'BillingService',
      'StripeService',
      'PlatformAlertsService',
      'EmailProcessor',
      'ExportProcessor',
      'BillingProcessor',
      'DataImportProcessor',
      'EmbeddingProcessor',
      'RagIndexProcessor',
      'TenantReembedProcessor',
      'FlowExecuteProcessor',
      'DataVectorProcessor',
      'S3KeysService',
      'CronLeaderService',
      'HealthService',
      'MetricsCollectorService',
      'ApiKeyCacheService',
      'WalSourceService',
      'RealtimeFanoutService',
      'RealtimePresenceService',
    ]) {
      expect({ absent, present: names.has(absent) }).toEqual({ absent, present: false });
    }
  });

  it('lists every provider with a start-up hook, so a new one is noticed', () => {
    const hooked = instances()
      .filter((p) => typeof p.instance.onModuleInit === 'function' || typeof p.instance.onApplicationBootstrap === 'function')
      .map((p) => p.name)
      // BullRegistrar is the framework piece that starts the consumers; it is meant to run.
      .filter((n) => n !== 'BullRegistrar')
      .sort();
    expect(hooked).toEqual([...EXPECTED_HOOKED].sort());
  });

  it('writes realtime bindings without the realtime subscriber machinery', () => {
    expect(moduleRef.get(RealtimeDataService)).toBeInstanceOf(MigrationRealtimeBindings);
  });

  it('builds the import processor with its job service and the document source', () => {
    const processor = moduleRef.get(ImportProcessor) as any;
    expect(processor.importService).toBeDefined();
    expect(processor.firestore).toBeDefined();
    expect(processor.postgres).toBe(moduleRef.get(PostgresMigrationService));
    expect(processor.mongodb).toBe(moduleRef.get(MongoMigrationService));
  });

  it('gives the MongoDB source the realtime bindings stand-in', () => {
    expect((moduleRef.get(MongoMigrationService) as any).realtime).toBe(moduleRef.get(RealtimeDataService));
  });

  it('dispatches a mongodb-import job to the MongoDB service with the shared cancel flag', async () => {
    const processor = moduleRef.get(ImportProcessor) as any;
    const mongodb = moduleRef.get(MongoMigrationService);
    const stopWatch = jest.fn();
    const watch = jest.spyOn(processor.importService, 'watchJobCancel').mockReturnValue(stopWatch);
    const cancelled = jest.spyOn(processor.importService, 'isJobCancelled').mockReturnValue(true);
    const run = jest.spyOn(mongodb, 'process').mockResolvedValue({ ok: true } as any);
    try {
      const job = { id: 45, name: MONGODB_JOB_NAME, data: {} };
      await expect(processor.process(job)).resolves.toEqual({ ok: true });
      expect(run).toHaveBeenCalledWith(job, expect.any(Function));
      expect((run.mock.calls[0][1] as () => boolean)()).toBe(true);
      expect(cancelled).toHaveBeenCalledWith('45');
      expect(watch).toHaveBeenCalledWith('45');
      expect(stopWatch).toHaveBeenCalled();
    } finally {
      watch.mockRestore();
      cancelled.mockRestore();
      run.mockRestore();
    }
  });

  it('dispatches a postgres-import job to the PostgreSQL service with the shared cancel flag', async () => {
    const processor = moduleRef.get(ImportProcessor) as any;
    const postgres = moduleRef.get(PostgresMigrationService);
    const stopWatch = jest.fn();
    const watch = jest.spyOn(processor.importService, 'watchJobCancel').mockReturnValue(stopWatch);
    const cancelled = jest.spyOn(processor.importService, 'isJobCancelled').mockReturnValue(true);
    const run = jest.spyOn(postgres, 'process').mockResolvedValue({ ok: true } as any);
    try {
      const job = { id: 44, name: POSTGRES_JOB_NAME, data: {} };
      await expect(processor.process(job)).resolves.toEqual({ ok: true });
      expect(run).toHaveBeenCalledWith(job, expect.any(Function));
      // The flag handed to the run is the processor's shared one (copied from Redis while the job runs).
      expect((run.mock.calls[0][1] as () => boolean)()).toBe(true);
      expect(cancelled).toHaveBeenCalledWith('44');
      expect(watch).toHaveBeenCalledWith('44');
      expect(stopWatch).toHaveBeenCalled();
    } finally {
      watch.mockRestore();
      cancelled.mockRestore();
      run.mockRestore();
    }
  });
});
