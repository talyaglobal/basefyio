import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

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
      message = 'Internal server error';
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

    response.status(status).json({
      statusCode: status,
      message,
      ...(code ? { code } : {}),
      ...(details ? { details } : {}),
      timestamp: new Date().toISOString(),
    });
  }
}
