import { Global, Module } from '@nestjs/common';
import { AuditLogWriterService } from './audit-log-writer.service';
import { DB_LOAD_CONFIG, readDbLoadConfig } from './db-load.config';

/**
 * What keeps the platform's own load on its Postgres down: batched audit
 * writes. Global so the app-wide interceptor and the guards in every module
 * reach the same per-replica instances.
 */
@Global()
@Module({
  providers: [{ provide: DB_LOAD_CONFIG, useFactory: () => readDbLoadConfig() }, AuditLogWriterService],
  exports: [DB_LOAD_CONFIG, AuditLogWriterService],
})
export class DbLoadModule {}
