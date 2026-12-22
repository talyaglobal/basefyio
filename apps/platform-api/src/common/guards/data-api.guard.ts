import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { csvFormulaGuardEnabled } from '../csv/formula-guard';
import { postgrestTypesEnabled } from '../../modules/projects/postgrest/value-format';

export const DATA_API_DISABLED = 'The Data API is disabled for this project';

/**
 * The REST data API (`/api/rest/v1/:table`, `/rpc`, `/api/rest/v1/collections`) serves only
 * projects whose Data API setting is on. A project that turned it off answers 403 on those
 * routes for every key; the dashboard, the SQL editor, auth and storage keep working, since
 * they do not pass through here.
 *
 * Runs after `ApiKeyGuard`, which names the project and already read the two columns
 * this guard needs on the same row (`request.apiKeyProject`), so a data request costs
 * one project lookup, not two (2026-12-07: the second read was 13.4 million calls).
 * When that copy is missing (a route that resolved the key another way) the row is
 * read here, as before.
 *
 * Leaves the project's exposed REST schemas on `req.restExposedSchemas` for the
 * PostgREST profile headers, its value-format switch on `req.restPostgrestTypes` and its CSV
 * formula protection on `req.restCsvFormulaGuard`.
 */
@Injectable()
export class DataApiGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const projectId: unknown = req.apiKeyPayload?.projectId;
    if (typeof projectId !== 'string' || !projectId) throw new ForbiddenException(DATA_API_DISABLED);
    const known = req.apiKeyProject;
    const row: {
      dataApiEnabled?: boolean | null;
      restExposedSchemas?: unknown;
      restPostgrestTypes?: boolean;
      restCsvFormulaGuard?: boolean;
      modules?: unknown;
    } | null =
      known && known.id === projectId && typeof known.dataApiEnabled === 'boolean'
        ? known
        : await this.prisma.project.findUnique({
            where: { id: projectId },
            select: { dataApiEnabled: true, restExposedSchemas: true, modules: true },
          });
    if (row?.dataApiEnabled === false) throw new ForbiddenException(DATA_API_DISABLED);
    // The schemas a profile header may choose (#264). A copy: the guard's row may
    // be shared with other requests through the key cache. The controller
    // validates them again.
    req.restExposedSchemas = Array.isArray(row?.restExposedSchemas) ? [...row!.restExposedSchemas] : [];
    // PostgREST value formats (#442), off unless the project turned them on.
    req.restPostgrestTypes = row?.restPostgrestTypes === true || postgrestTypesEnabled(row?.modules);
    // CSV answers neutralise spreadsheet formulas (#622), off unless the project turned it on.
    req.restCsvFormulaGuard = row?.restCsvFormulaGuard === true || csvFormulaGuardEnabled(row?.modules);
    return true;
  }
}
