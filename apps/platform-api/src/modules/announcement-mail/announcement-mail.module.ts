import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AnnouncementMailController } from './announcement-mail.controller';
import { AnnouncementMailService } from './announcement-mail.service';

/** Product news mail: weekly changelog digest, unsubscribe links and the per-user preference. Off by default. */
@Module({
  imports: [AuthModule],
  controllers: [AnnouncementMailController],
  providers: [AnnouncementMailService],
  exports: [AnnouncementMailService],
})
export class AnnouncementMailModule {}
