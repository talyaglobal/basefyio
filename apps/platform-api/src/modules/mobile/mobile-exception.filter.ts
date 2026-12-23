import { Catch } from '@nestjs/common';
import { RATE_LIMITED } from '../../common/errors/auth-errors';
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
  protected body(body: ErrorBody): ErrorBody {
    const list = Array.isArray(body.message);
    // The dashboard's rate-limit code is not in the mobile contract: installed apps keep the one they know.
    const code = body.code === RATE_LIMITED ? DEFAULT_CODES[429] : body.code;
    return {
      ...body,
      message: list ? (body.message as string[]).join('; ') : body.message,
      code:
        code ??
        (list ? 'validation_failed' : (DEFAULT_CODES[body.statusCode] ?? (body.statusCode >= 500 ? 'internal_error' : 'request_failed'))),
    };
  }
}
