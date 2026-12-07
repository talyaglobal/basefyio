import type { NextFunction, Request, Response } from 'express';

/**
 * Express error handler placed right after the body parsers (#333).
 *
 * A body the JSON parser cannot read never reaches Nest, so the global
 * exception filter never sees it; Express's default handler answered with an
 * HTML page, and because CORS ran after the parser that page carried no
 * Access-Control-Allow-Origin, so a browser reported "Failed to fetch" instead
 * of the 400. This answers the same JSON shape as AllExceptionsFilter.
 * Anything that is not a body-parser error is passed on untouched.
 */
export function bodyParseErrorHandler(err: any, _req: Request, res: Response, next: NextFunction): void {
  const type: unknown = err?.type;
  if (typeof type !== 'string' || res.headersSent) return next(err);

  let status: number;
  let message: string;
  let code: string;
  switch (type) {
    case 'entity.parse.failed':
      status = 400;
      message = 'Request body is not valid JSON';
      code = 'invalid_json';
      break;
    case 'entity.too.large':
      status = 413;
      message = 'Request body is too large';
      code = 'payload_too_large';
      break;
    case 'encoding.unsupported':
    case 'charset.unsupported':
      status = 415;
      message = 'Request body encoding is not supported';
      code = 'unsupported_encoding';
      break;
    case 'request.aborted':
      status = 400;
      message = 'The request body was cut off before it was complete';
      code = 'request_aborted';
      break;
    default:
      return next(err);
  }
  res.status(status).json({ statusCode: status, message, code, timestamp: new Date().toISOString() });
}
