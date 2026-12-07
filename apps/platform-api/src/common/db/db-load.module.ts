import { Global, Module } from '@nestjs/common';
import { AuditLogWriterService } from './audit-log-writer.service';
import { DB_LOAD_CONFIG, readDbLoadConfig } from './db-load.config';
import { ApiKeyCacheService } from '../guards/api-key-cache.service';
import { DbLoadStatsService } from './db-load-stats.service';

/**
 * What keeps the platform's own load on its Postgres down: batched audit
 * writes, the API-key cache and a minute stats line. Global so the app-wide interceptor and the guards in every module
 * reach the same per-replica instances.
 */
@Global()
@Module({
  providers: [{ provide: DB_LOAD_CONFIG, useFactory: () => readDbLoadConfig() }, AuditLogWriterService, ApiKeyCacheService, DbLoadStatsService],
  exports: [DB_LOAD_CONFIG, AuditLogWriterService, ApiKeyCacheService],
})
export class DbLoadModule {}
