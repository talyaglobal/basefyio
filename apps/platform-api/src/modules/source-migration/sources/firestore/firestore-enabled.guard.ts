import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { FirestoreMigrationService } from './firestore-migration.service';

/**
 * The Firestore switch, checked before the request body is validated: while the source is off, every request to
 * its routes gets the 404 of a route that does not exist, whatever the body holds (a malformed body must not
 * reveal that the route is there by answering 400).
 */
@Injectable()
export class FirestoreEnabledGuard implements CanActivate {
  constructor(private readonly firestore: FirestoreMigrationService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const body = req?.body;
    const teamId = body && typeof body === 'object' && typeof body.teamId === 'string' ? body.teamId : '';
    const userId = typeof req?.user?.sub === 'string' ? req.user.sub : '';
    if (!(await this.firestore.enabled(teamId, userId))) {
      throw new NotFoundException(`Cannot ${String(req?.method ?? 'POST')} ${String(req?.originalUrl ?? req?.url ?? '').split('?')[0]}`);
    }
    return true;
  }
}
