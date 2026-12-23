import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { AccountExportController } from './account-export.controller';
import { AccountExportService } from './account-export.service';
import { AccountExportProcessor } from './account-export.processor';

/** "Download my data" (GDPR Art. 15/20, KVKK m.11). Prisma, Redis, e-mail and the queues are global. */
@Module({
  imports: [HttpModule, AuthModule, StorageModule],
  controllers: [AccountExportController],
  providers: [AccountExportService, AccountExportProcessor],
})
export class AccountExportModule {}
