import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { CouchbaseMigrationService } from './couchbase-migration.service';
import { StartCouchbaseDto, ValidateCouchbaseDto } from './couchbase-migration.dto';
import { CouchbaseEnabledGuard } from './couchbase-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a Couchbase bucket into a new project's document collections. Off unless MIGRATION_SOURCE_COUCHBASE is on:
 * until then both routes answer 404. Status, events and cancel of a started job are the shared import-job routes
 * (`/projects/import-supabase/jobs/:jobId/...`).
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(CouchbaseEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class CouchbaseMigrationController {
  constructor(private readonly couchbase: CouchbaseMigrationService) {}

  /** Connect, list the collections and return the proposal to approve. Reads only. */
  @Scopes('projects:write')
  @Post('couchbase/validate')
  async validate(@Body() body: ValidateCouchbaseDto, @CurrentUser() user: JwtPayload) {
    return this.couchbase.validate(body, user.sub);
  }

  /** Create the project and queue the copy of an approved proposal. */
  @Scopes('projects:write')
  @Post('couchbase')
  async start(@Body() body: StartCouchbaseDto, @CurrentUser() user: JwtPayload) {
    return this.couchbase.start(body, user.sub);
  }
}
