import { Module } from '@nestjs/common';
import { NetworkRestrictionsController } from './network-restrictions.controller';
import { NetworkRestrictionsService } from './network-restrictions.service';

// PgBouncerModule is @Global(), so PgBouncerService needs no import here.
@Module({
  controllers: [NetworkRestrictionsController],
  providers: [NetworkRestrictionsService],
})
export class NetworkRestrictionsModule {}
