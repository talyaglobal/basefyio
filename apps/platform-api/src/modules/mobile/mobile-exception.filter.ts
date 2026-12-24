import { Catch, HttpException } from '@nestjs/common';
import { RATE_LIMITED } from '../../common/errors/auth-errors';
import { hasDashboardCode } from '../../common/errors/coded';
import { AllExceptionsFilter, ErrorBody } from '../../common/filters/all-exceptions.filter';

const DEFAULT_CODES: Record<number, string> = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'too_large',
  429: 'rate_limited',
  503: 'unavailable',
};

/**
 * The platform's error answer, with the two promises the mobile contract makes: `code` is always there
 * (the apps localise by it), and `message` is always one string. Status and wording stay those of the
 * services, so a refusal reads the same here and on the web routes.
 */
@Catch()
export class MobileExceptionFilter extends AllExceptionsFilter {
  protected body(body: ErrorBody, exception?: unknown): ErrorBody {
    const list = Array.isArray(body.message);
    // The dashboard's rate-limit code is not in the mobile contract: installed apps keep the one they know.
    // Nor are the codes the services gave their texts for the dashboard: those answers keep the code of their status.
    const forDashboard = exception instanceof HttpException && hasDashboardCode(exception.getResponse());
    const code = forDashboard ? undefined : body.code === RATE_LIMITED ? DEFAULT_CODES[429] : body.code;
    return {
      ...body,
      ...(forDashboard ? { details: undefined } : {}),
      message: list ? (body.message as string[]).join('; ') : body.message,
      code:
        code ??
        (list ? 'validation_failed' : (DEFAULT_CODES[body.statusCode] ?? (body.statusCode >= 500 ? 'internal_error' : 'request_failed'))),
    };
  }
}
