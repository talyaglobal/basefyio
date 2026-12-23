import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { FeaturesModule } from '../features/features.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlatformStatusModule } from '../platform-status/platform-status.module';
import { ProjectsModule } from '../projects/projects.module';
import { TeamsModule } from '../teams/teams.module';
import { MobileBootstrapService } from './mobile-bootstrap.service';
import { MobileDevicesService } from './mobile-devices.service';
import { MobileHomeService } from './mobile-home.service';
import { MOBILE_CONTROLLERS } from './mobile.controllers';
import { MobileSettings } from './mobile-settings.service';

/**
 * The versioned API of the basefyio mobile apps. Installed apps live for months while the dashboard's
 * routes change weekly, so the apps get a surface of their own: thin controllers over the same services
 * (and so the same permission checks), described by apps/mobile/contract/platform-mobile.openapi.json,
 * which CI keeps current and free of breaking changes. Off unless MOBILE_API_ENABLED=true.
 */
@Module({
  imports: [
    AuthModule,
    BillingModule,
    FeaturesModule,
    NotificationsModule,
    PlatformStatusModule,
    ProjectsModule,
    TeamsModule,
  ],
  controllers: MOBILE_CONTROLLERS,
  providers: [MobileSettings, MobileBootstrapService, MobileDevicesService, MobileHomeService],
})
export class MobileModule {}
