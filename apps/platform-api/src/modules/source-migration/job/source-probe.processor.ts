import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Job } from 'bullmq';
import { RedisService } from '../../redis/redis.service';
import { MongoMigrationService } from '../sources/mongodb/mongodb-migration.service';
import { PostgresMigrationService } from '../sources/postgres/postgres-migration.service';
import { CouchbaseMigrationService } from '../sources/couchbase/couchbase-migration.service';
import { MysqlMigrationService } from '../sources/mysql/mysql-migration.service';
import { MssqlMigrationService } from '../sources/mssql/mssql-migration.service';
import { PocketbaseMigrationService } from '../sources/pocketbase/pocketbase-migration.service';
import { AppwriteMigrationService } from '../sources/appwrite/appwrite-migration.service';
import {
  MIGRATIONS_UNAVAILABLE,
  PROBE_ALIVE_S,
  PROBE_HEARTBEAT_MS,
  PROBE_QUEUE,
  PROBE_RESULT_PREFIX,
  PROBE_RESULT_TTL_S,
  PROBE_WORKER_KEY,
  probeConcurrency,
  toProbeAnswer,
  unsealProbeInput,
  type ProbeAnswer,
  type ProbeJobData,
} from './remote-probe';

/** What a probe gives its service besides the input: the time left before nobody waits for the answer. */
export interface ProbeContext {
  remainingMs: number;
}

/**
 * The migration worker's side of the source probes (job/remote-probe.ts): runs the MongoDB and PostgreSQL validate
 * and start checks for the api, answers under the result key, and keeps the heartbeat that tells the api a worker
 * is there. Listed only in MigrationWorkerModule (MIGRATION_WORKER=only).
 */
@Processor(PROBE_QUEUE, { concurrency: probeConcurrency() })
export class SourceProbeProcessor extends WorkerHost implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SourceProbeProcessor.name);
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(
    private readonly mongodb: MongoMigrationService,
    private readonly postgres: PostgresMigrationService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly mysql?: MysqlMigrationService,
    @Optional() private readonly couchbase?: CouchbaseMigrationService,
    @Optional() private readonly mssql?: MssqlMigrationService,
    @Optional() private readonly pocketbase?: PocketbaseMigrationService,
    @Optional() private readonly appwrite?: AppwriteMigrationService,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    const beat = () => {
      void this.redis
        ?.getDurableClient()
        .set(PROBE_WORKER_KEY, '1', 'EX', PROBE_ALIVE_S)
        .catch((err: any) => this.logger.warn(`Probe heartbeat failed: ${err?.message}`));
    };
    beat();
    this.heartbeat = setInterval(beat, PROBE_HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
  }

  async process(job: Job<ProbeJobData>): Promise<void> {
    const { kind, sealed, deadlineAt } = job.data ?? ({} as ProbeJobData);
    const remainingMs = Number(deadlineAt) - Date.now();
    // Nobody waits for it any more (a late pick-up, a stalled retry): never dial the source.
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return;
    let answer: ProbeAnswer;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const input = unsealProbeInput<Record<string, unknown>>(sealed);
      const work = this.dispatch(kind, input, { remainingMs });
      work.catch(() => undefined);
      const abandoned = new Promise<'abandoned'>((r) => {
        timer = setTimeout(() => r('abandoned'), remainingMs);
      });
      const got = await Promise.race([work.then((value) => ({ value })), abandoned]);
      if (got === 'abandoned') return;
      answer = { ok: true, value: got.value };
    } catch (err) {
      answer = toProbeAnswer(err);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (Date.now() >= deadlineAt) return;
    await this.redis
      ?.getDurableClient()
      .set(PROBE_RESULT_PREFIX + String(job.id), JSON.stringify(answer), 'EX', PROBE_RESULT_TTL_S)
      .catch((err: any) => this.logger.warn(`Could not store the answer of probe ${String(job.id)}: ${err?.message}`));
  }

  private dispatch(kind: string, input: Record<string, unknown>, ctx: ProbeContext): Promise<unknown> {
    switch (kind) {
      case 'mongodb-validate':
        return this.mongodb.probeValidate(input, ctx);
      case 'mongodb-start-check':
        return this.mongodb.probeStartCheck(input, ctx);
      case 'postgres-validate':
        return this.postgres.probeValidate(input);
      case 'postgres-start-check':
        return this.postgres.probeStartCheck(input);
      case 'mysql-validate':
        return this.mysql ? this.mysql.probeValidate(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'mysql-start-check':
        return this.mysql ? this.mysql.probeStartCheck(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'mssql-validate':
        return this.mssql ? this.mssql.probeValidate(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'mssql-start-check':
        return this.mssql ? this.mssql.probeStartCheck(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'couchbase-validate':
        return this.couchbase ? this.couchbase.probeValidate(input, ctx) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'couchbase-start-check':
        return this.couchbase ? this.couchbase.probeStartCheck(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'pocketbase-validate':
        return this.pocketbase ? this.pocketbase.probeValidate(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'pocketbase-start-check':
        return this.pocketbase ? this.pocketbase.probeStartCheck(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'appwrite-validate':
        return this.appwrite ? this.appwrite.probeValidate(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      case 'appwrite-start-check':
        return this.appwrite ? this.appwrite.probeStartCheck(input) : Promise.reject(new Error(MIGRATIONS_UNAVAILABLE));
      default:
        return Promise.reject(Object.assign(new Error(MIGRATIONS_UNAVAILABLE), { probeKind: String(kind).slice(0, 40) }));
    }
  }
}
