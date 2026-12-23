import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { AppwriteMigrationService } from './appwrite-migration.service';

/**
 * The Appwrite switch (MIGRATION_SOURCE_APPWRITE), checked before the body is validated: while the source is
 * off, every request to its routes gets the 404 of a route that does not exist, whatever the body holds.
 */
@Injectable()
export class AppwriteEnabledGuard implements CanActivate {
  constructor(private readonly appwrite: AppwriteMigrationService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const body = req?.body;
    const teamId = body && typeof body === 'object' && typeof body.teamId === 'string' ? body.teamId : '';
    const userId = typeof req?.user?.sub === 'string' ? req.user.sub : '';
    if (!(await this.appwrite.enabled(teamId, userId))) {
      throw new NotFoundException(`Cannot ${String(req?.method ?? 'POST')} ${String(req?.originalUrl ?? req?.url ?? '').split('?')[0]}`);
    }
    return true;
  }
}
