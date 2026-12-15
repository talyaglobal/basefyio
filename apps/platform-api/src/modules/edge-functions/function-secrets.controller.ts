import { Body, Controller, Delete, Get, Param, Put, Req, UseGuards } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { FunctionSecretsService } from './function-secrets.service';

/**
 * Secrets of a project's functions. Credentials, so `secrets:*` like the project keys and S3 keys.
 * Responses carry names and digests only; a value is written once and never read back.
 * Closed by the same four gates as the functions routes.
 */
@Controller('projects/:projectId/function-secrets')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class FunctionSecretsController {
  constructor(private readonly secrets: FunctionSecretsService) {}

  @Scopes('secrets:read')
  @Get()
  list(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.secrets.list(projectId, user?.sub);
  }

  /** Body: `{ "secrets": [{ "name": "STRIPE_KEY", "value": "..." }] }` or `{ "secrets": { "STRIPE_KEY": "..." } }`. */
  @Scopes('secrets:write')
  @Put()
  set(@Param('projectId') projectId: string, @Body() body: unknown, @CurrentUser() user: JwtPayload, @Req() req: any) {
    return this.secrets.upsert(projectId, body, user?.sub, req?.platformToken ? 'token' : 'session');
  }

  @Scopes('secrets:write')
  @Delete(':name')
  remove(
    @Param('projectId') projectId: string,
    @Param('name') name: string,
    @CurrentUser() user: JwtPayload,
    @Req() req: any,
  ) {
    return this.secrets.remove(projectId, name, user?.sub, req?.platformToken ? 'token' : 'session');
  }
}
