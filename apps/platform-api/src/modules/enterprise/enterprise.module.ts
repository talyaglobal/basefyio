import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EnterpriseInquiriesController } from './enterprise-inquiries.controller';
import { EnterpriseInquiriesService } from './enterprise-inquiries.service';

/** Enterprise inquiries from the website: mailed to sales, nothing stored. */
@Module({
  // AuthModule: TurnstileService (the form's human check). EmailModule and RedisModule are global.
  imports: [AuthModule],
  controllers: [EnterpriseInquiriesController],
  providers: [EnterpriseInquiriesService],
})
export class EnterpriseModule {}
