import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { FeaturesModule } from '../features/features.module';
import { AuthModule } from '../auth/auth.module';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { RealtimeStreamService } from '../../common/realtime/realtime-stream.service';
import { CareersPublicController, CareersAcceptingGuard, CvUploadErrorsInterceptor } from './careers-public.controller';
import { CareersAdminController } from './careers-admin.controller';
import { CareersService } from './careers.service';
import { CareersAdminService } from './careers-admin.service';
import { CareersSeedService } from './careers-seed.service';

/** Careers: public postings and application intake, root review in the console (plan §8). */
@Module({
  // AuthModule: TurnstileService (the form's human check).
  imports: [StorageModule, FeaturesModule, AuthModule],
  controllers: [CareersPublicController, CareersAdminController],
  providers: [
    CareersService,
    CareersAdminService,
    CareersSeedService,
    CareersAcceptingGuard,
    CvUploadErrorsInterceptor,
    RootRoleGuard,
    RealtimeEventsService,
    RealtimeStreamService,
  ],
})
export class CareersModule {}
