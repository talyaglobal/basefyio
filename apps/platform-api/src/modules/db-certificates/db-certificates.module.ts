import { Module } from '@nestjs/common';
import { PlatformAlertsModule } from '../platform-alerts/platform-alerts.module';
import { DbCertificatesController } from './db-certificates.controller';
import { DbCertificatesPublicController } from './db-certificates-public.controller';
import { DbCertificatesService } from './db-certificates.service';

// PgBouncerModule and ClusterModule are @Global(): PgBouncerService and CronLeaderService need no import here.
@Module({
  imports: [PlatformAlertsModule],
  controllers: [DbCertificatesController, DbCertificatesPublicController],
  providers: [DbCertificatesService],
  exports: [DbCertificatesService],
})
export class DbCertificatesModule {}
