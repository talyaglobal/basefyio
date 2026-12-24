import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { map, Observable } from 'rxjs';
import { withTextCodes } from './text-codes';

/** Adds `textCodes` to an answer that carries report lines (`warnings`, `notMigrated`, a proposal). */
@Injectable()
export class TextCodesInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map((body) => withTextCodes(body)));
  }
}
