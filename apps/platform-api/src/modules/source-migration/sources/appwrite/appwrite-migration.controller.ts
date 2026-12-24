import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { AppwriteMigrationService } from './appwrite-migration.service';
import { StartAppwriteDto, ValidateAppwriteDto } from './appwrite-migration.dto';
import { AppwriteEnabledGuard } from './appwrite-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy an Appwrite server's collections into a new project's PostgreSQL database. Off unless
 * MIGRATION_SOURCE_APPWRITE is on: then both routes answer 404. Status, events and cancel of a started job are the
 * shared import-job routes (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue.
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(AppwriteEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class AppwriteMigrationController {
  constructor(private readonly appwrite: AppwriteMigrationService) {}

  /** Check the API key, read the collections, and report what will and will not be migrated. Reads only. */
  @Scopes('projects:write')
  @Post('appwrite/validate')
  async validate(@Body() body: ValidateAppwriteDto, @CurrentUser() user: JwtPayload) {
    return this.appwrite.validate(body, user.sub);
  }

  /** Create the project and queue the copy. */
  @Scopes('projects:write')
  @Post('appwrite')
  async start(@Body() body: StartAppwriteDto, @CurrentUser() user: JwtPayload) {
    return this.appwrite.start(body, user.sub);
  }
}
