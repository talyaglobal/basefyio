import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { CouchbaseMigrationService } from './couchbase-migration.service';

/**
 * The Couchbase switch (MIGRATION_SOURCE_COUCHBASE), checked before the body is validated: while the source is off,
 * every request to its routes gets the 404 of a route that does not exist, whatever the body holds.
 */
@Injectable()
export class CouchbaseEnabledGuard implements CanActivate {
  constructor(private readonly couchbase: CouchbaseMigrationService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const body = req?.body;
    const teamId = body && typeof body === 'object' && typeof body.teamId === 'string' ? body.teamId : '';
    const userId = typeof req?.user?.sub === 'string' ? req.user.sub : '';
    if (!(await this.couchbase.enabled(teamId, userId))) {
      throw new NotFoundException(`Cannot ${String(req?.method ?? 'POST')} ${String(req?.originalUrl ?? req?.url ?? '').split('?')[0]}`);
    }
    return true;
  }
}
