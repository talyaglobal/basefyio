import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor, ServiceUnavailableException } from '@nestjs/common';
import { Observable, catchError, throwError } from 'rxjs';

/** Postgres `undefined_table`, with or without the wrapper of the query builder. */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '42P01' || e?.cause?.code === '42P01';
}

/**
 * For the modules whose tables come from the Drizzle migrations, which are applied by hand: a server
 * where that has not happened says the feature is not available there instead of "Internal server error".
 */
@Injectable()
export class MissingTablesInterceptor implements NestInterceptor {
  private readonly logger = new Logger(MissingTablesInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((err) => {
        if (!isMissingTable(err)) return throwError(() => err);
        this.logger.warn(`${context.getClass().name}: the tables of this feature do not exist on this server`);
        return throwError(
          () =>
            new ServiceUnavailableException({
              code: 'FEATURE_NOT_AVAILABLE',
              message: 'This feature is not available on this server yet.',
            }),
        );
      }),
    );
  }
}
