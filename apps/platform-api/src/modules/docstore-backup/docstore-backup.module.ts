import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { PlatformAlertsModule } from '../platform-alerts/platform-alerts.module';
import { DocstoreBackupController } from './docstore-backup.controller';
import { DocstoreBackupService } from './docstore-backup.service';

/** Nightly backup of the Data Engine's MongoDB document store into the platform object store. */
@Module({
  imports: [StorageModule, PlatformAlertsModule],
  controllers: [DocstoreBackupController],
  providers: [DocstoreBackupService],
})
export class DocstoreBackupModule {}
