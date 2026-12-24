import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { MongoMigrationService } from './mongodb-migration.service';
import { StartMongoDto, ValidateMongoDto } from './mongodb-migration.dto';
import { MongoEnabledGuard } from './mongodb-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a MongoDB database into a new project's document collections (plan: migration-sources, section 2(b)). Off
 * unless MIGRATION_SOURCE_MONGODB is on: until then both routes answer 404. Status,
 * events and cancel of a started job are the shared import-job routes (`/projects/import-supabase/jobs/:jobId/...`).
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(MongoEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class MongoMigrationController {
  constructor(private readonly mongodb: MongoMigrationService) {}

  /** Connect, list the collections and return the proposal to approve. Reads only. */
  @Scopes('projects:write')
  @Post('mongodb/validate')
  async validate(@Body() body: ValidateMongoDto, @CurrentUser() user: JwtPayload) {
    return this.mongodb.validate(body, user.sub);
  }

  /** Create the project and queue the copy of an approved proposal. */
  @Scopes('projects:write')
  @Post('mongodb')
  async start(@Body() body: StartMongoDto, @CurrentUser() user: JwtPayload) {
    return this.mongodb.start(body, user.sub);
  }
}
