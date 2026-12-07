import { Global, Module } from '@nestjs/common';
import { AuditLogWriterService } from './audit-log-writer.service';
import { DB_LOAD_CONFIG, readDbLoadConfig } from './db-load.config';
import { ApiKeyCacheService } from '../guards/api-key-cache.service';

/**
 * What keeps the platform's own load on its Postgres down: batched audit
 * writes and the API-key cache. Global so the app-wide interceptor and the guards in every module
 * reach the same per-replica instances.
 */
@Global()
@Module({
  providers: [{ provide: DB_LOAD_CONFIG, useFactory: () => readDbLoadConfig() }, AuditLogWriterService, ApiKeyCacheService],
  exports: [DB_LOAD_CONFIG, AuditLogWriterService, ApiKeyCacheService],
})
export class DbLoadModule {}
