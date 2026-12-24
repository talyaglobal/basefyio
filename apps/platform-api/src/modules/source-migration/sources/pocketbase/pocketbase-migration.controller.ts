import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { PocketbaseMigrationService } from './pocketbase-migration.service';
import { StartPocketbaseDto, ValidatePocketbaseDto } from './pocketbase-migration.dto';
import { PocketbaseEnabledGuard } from './pocketbase-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a PocketBase server's collections into a new project's PostgreSQL database. Off unless
 * MIGRATION_SOURCE_POCKETBASE is on: then both routes answer 404. Status, events and cancel of a started job are the
 * shared import-job routes (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue.
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(PocketbaseEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class PocketbaseMigrationController {
  constructor(private readonly pocketbase: PocketbaseMigrationService) {}

  /** Sign in, read the collections, and report what will and will not be migrated. Reads only. */
  @Scopes('projects:write')
  @Post('pocketbase/validate')
  async validate(@Body() body: ValidatePocketbaseDto, @CurrentUser() user: JwtPayload) {
    return this.pocketbase.validate(body, user.sub);
  }

  /** Create the project and queue the copy. */
  @Scopes('projects:write')
  @Post('pocketbase')
  async start(@Body() body: StartPocketbaseDto, @CurrentUser() user: JwtPayload) {
    return this.pocketbase.start(body, user.sub);
  }
}
