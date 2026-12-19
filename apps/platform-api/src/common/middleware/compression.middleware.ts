import compression = require('compression');
import type { Request, RequestHandler, Response } from 'express';

/**
 * Response compression for the public API. Until now only the old compose host compressed (Traefik labels); on the
 * cluster the API answered JSON uncompressed (feedback #70).
 *
 * Only what is safe to buffer and re-encode is compressed: text-like bodies of at least 1 KB (the `compression`
 * default filter already leaves images, video, archives and anything with `Content-Encoding` or
 * `Cache-Control: no-transform` alone). On top of that, this refuses:
 *  - a stream that must reach the client event by event: server-sent events (by response type, by `Accept`, and by
 *    path for the realtime/stream routes), WebSocket upgrades;
 *  - object bytes: storage downloads, renders, signed URLs, resumable (tus) and upload-session traffic keep their
 *    exact `Content-Length`, ETag and Range semantics;
 *  - a Range request, which asks for bytes of the identity representation;
 *  - a function invocation, whose body is the customer's own and may stream.
 */
const NEVER_COMPRESS_PATH =
  /\/(?:realtime|stream|events|ws|socket\.io|functions\/v1|upload-sessions|tus)(?:\/|$)|\/storage\/v1\/|\/objects\/(?:download|render)(?:\/|$)/;

export function shouldCompress(req: Pick<Request, 'headers' | 'originalUrl' | 'url'>, res: Pick<Response, 'getHeader'>): boolean {
  const url = req.originalUrl ?? req.url ?? '';
  if (NEVER_COMPRESS_PATH.test(url.split('?')[0])) return false;
  const h = req.headers ?? {};
  if (h.range || h.upgrade) return false;
  if (typeof h.accept === 'string' && h.accept.includes('text/event-stream')) return false;
  const type = String(res.getHeader('Content-Type') ?? '');
  if (/text\/event-stream/i.test(type)) return false;
  // The package's own rules: compressible media type, no `x-no-compression` request header.
  return compression.filter(req as Request, res as Response);
}

export function apiCompression(): RequestHandler {
  return compression({ threshold: 1024, filter: shouldCompress });
}
