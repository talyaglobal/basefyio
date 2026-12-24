import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { databaseUnavailable, isDatabaseUnavailable } from '../pg/database-unavailable';

/**
 * What a platform database refusal means to the caller when no handler answered it: two requests at the same moment
 * (one created the record, or removed it, first), or text Postgres cannot store. The database's own words stay in the log.
 */
function databaseRefusal(err: Error & { code?: unknown }): { status: number; message: string; code: string } | null {
  if (!err.name.startsWith('PrismaClient')) return null;
  if (err.code === 'P2002') return { status: HttpStatus.CONFLICT, code: 'already_exists', message: 'This record already exists' };
  if (err.code === 'P2025') return { status: HttpStatus.NOT_FOUND, code: 'not_found', message: 'This record no longer exists' };
  if (/invalid byte sequence for encoding|unsupported Unicode escape sequence/.test(err.message)) {
    return { status: HttpStatus.BAD_REQUEST, code: 'invalid_text', message: 'The request contains a character that cannot be stored (NUL)' };
  }
  return null;
}

export interface ErrorBody {
  statusCode: number;
  /** Validation errors come as a list. */
  message: string | string[];
  code?: string;
  details?: unknown;
  timestamp: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(thrown: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (response.headersSent) {
      // The answer is already on its way (a download, an event stream): cut it, so the caller sees an incomplete
      // answer instead of a complete-looking one.
      this.logger.error(`Failed after the answer had started: ${(thrown as Error)?.message ?? thrown}`, (thrown as Error)?.stack);
      if (!response.writableEnded) response.destroy();
      return;
    }

    // A database that is away is a 503 the caller may repeat, not a fault of the platform's code. Whether a write got
    // through is not known here, so only a read is told to come back.
    let exception = thrown;
    if (isDatabaseUnavailable(thrown)) {
      this.logger.error(`Database unavailable: ${(thrown as Error).message}`, (thrown as Error).stack);
      const method = ctx.getRequest<{ method?: string }>()?.method;
      exception = databaseUnavailable(method !== 'GET' && method !== 'HEAD');
    }

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    // A stable machine-readable code a handler chose to attach (`new ConflictException({ code, message })`).
    let code: string | undefined;
    // Structured detail a handler chose to attach (`{ message, details }`), e.g. an SQL error position.
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      message = typeof res === 'string' ? res : (res as any).message || message;
      if (typeof res === 'object' && res && typeof (res as any).code === 'string') {
        code = (res as any).code;
      }
      if (typeof res === 'object' && res && (res as any).details && typeof (res as any).details === 'object') {
        details = (res as any).details;
      }
    } else if (exception instanceof Error) {
      this.logger.error(exception.message, exception.stack);
      // Don't leak internal error details to the client
      const refusal = databaseRefusal(exception);
      if (refusal) ({ status, message, code } = refusal);
    }

    // A handler that knows when to retry (a sign-in lockout, an unavailable dependency) says so in details.
    const retryAfter = (details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
    if (
      (status === HttpStatus.TOO_MANY_REQUESTS || status === HttpStatus.SERVICE_UNAVAILABLE) &&
      typeof retryAfter === 'number' &&
      retryAfter > 0
    ) {
      response.setHeader('Retry-After', String(Math.ceil(retryAfter)));
    }

    response.status(status).json(
      this.body({
        statusCode: status,
        message,
        ...(code ? { code } : {}),
        ...(details ? { details } : {}),
        timestamp: new Date().toISOString(),
      }, exception),
    );
  }

  /** The answer as it is sent. A surface with a stricter error contract overrides this (modules/mobile). */
  protected body(body: ErrorBody, _exception?: unknown): ErrorBody {
    return body;
  }
}
